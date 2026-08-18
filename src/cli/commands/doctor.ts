import { execFile } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { activeContextWindow, activeModel } from '../../config/schema.js';
import { pricingFor } from '../../domain/usage.js';
import { withDeadline } from '../../kernel/async.js';
import { resolveAppPaths } from '../../kernel/paths.js';
import { describeProviders } from '../../llm/registry.js';
import { createProvider } from '../../llm/registry.js';
import { McpManager } from '../../mcp/manager.js';
import { WorkspaceGuard } from '../../security/workspace.js';
import { ToolRegistry } from '../../tools/registry.js';
import type { AppContext } from '../bootstrap.js';
import { createPalette, resolveColorEnabled, SYMBOLS } from '../render/theme.js';

const execFileAsync = promisify(execFile);

/**
 * `ares doctor` — diagnose the installation.
 *
 * The previous version checked three things (provider reachability, `git
 * --version`, Node major) and returned exit code 0 no matter what it found, so it
 * was useless in a setup script. This checks configuration validity, provider
 * readiness *and* reachability, credential presence, workspace trust, filesystem
 * permissions, external tooling, and every configured MCP server — and exits
 * non-zero when something is actually broken.
 */

interface Check {
  readonly label: string;
  readonly status: 'ok' | 'warn' | 'fail';
  readonly detail: string;
  readonly hint?: string | undefined;
}

export async function doctorCommand(app: AppContext): Promise<number> {
  const palette = createPalette(resolveColorEnabled('auto'));
  const out = (text: string): void => {
    process.stdout.write(`${text}\n`);
  };
  const checks: Check[] = [];

  out('');
  out(`${palette.brand('ARES')} ${palette.dim(`v${app.version}`)} — diagnostics`);
  out('');

  // ── Runtime ───────────────────────────────────────────────────────────
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  checks.push(
    nodeMajor >= 20
      ? { label: 'Node.js', status: 'ok', detail: process.version }
      : {
          label: 'Node.js',
          status: 'fail',
          detail: `${process.version} — ARES requires 20 or newer`,
          hint: 'Install Node 20+ (nvm install 20).',
        },
  );

  // ── Configuration ─────────────────────────────────────────────────────
  let config;
  try {
    config = await app.config.load();
    checks.push({ label: 'Configuration', status: 'ok', detail: app.config.storePath });
  } catch (error) {
    checks.push({
      label: 'Configuration',
      status: 'fail',
      detail: error instanceof Error ? error.message : String(error),
      hint: 'Repair it, or run `ares config reset`.',
    });
    printChecks(checks, palette, out);
    return 1;
  }

  // Config file permissions: this file holds credentials.
  const paths = resolveAppPaths();
  try {
    const info = await stat(app.config.storePath);
    const mode = info.mode & 0o777;
    checks.push(
      mode <= 0o600
        ? { label: 'Config permissions', status: 'ok', detail: `0${mode.toString(8)}` }
        : {
            label: 'Config permissions',
            status: 'warn',
            detail: `0${mode.toString(8)} — readable by other users on this machine`,
            hint: `Run: chmod 600 ${app.config.storePath}`,
          },
    );
  } catch {
    checks.push({ label: 'Config permissions', status: 'ok', detail: 'no config file yet (defaults in use)' });
  }

  // ── Writable state directories ────────────────────────────────────────
  for (const [label, directory] of [
    ['State directory', paths.state],
    ['Cache directory', paths.cache],
  ] as const) {
    try {
      await access(directory, constants.W_OK);
      checks.push({ label, status: 'ok', detail: directory });
    } catch {
      // Not yet created is fine — it is made on demand with mode 0700.
      checks.push({ label, status: 'ok', detail: `${directory} (created on demand)` });
    }
  }

  // ── Provider readiness and reachability ───────────────────────────────
  const providers = describeProviders(config);
  const active = providers.find((entry) => entry.active);
  if (active === undefined || !active.ready) {
    checks.push({
      label: `Provider (${config.provider})`,
      status: 'fail',
      detail: 'not configured',
      hint: active?.detail,
    });
  } else {
    const deadline = withDeadline(15_000);
    try {
      const provider = createProvider(config, app.logger);
      const health = await provider.healthCheck(deadline.signal);
      checks.push(
        health.ok
          ? { label: `Provider (${config.provider})`, status: 'ok', detail: health.detail }
          : {
              label: `Provider (${config.provider})`,
              status: 'fail',
              detail: health.detail,
              hint: hintForProvider(config.provider),
            },
      );
      if (health.models !== undefined && health.models.length > 0) {
        checks.push({
          label: 'Models available',
          status: 'ok',
          detail: `${health.models.length} (${health.models.slice(0, 4).join(', ')}${health.models.length > 4 ? ', …' : ''})`,
        });
      }
    } catch (error) {
      checks.push({
        label: `Provider (${config.provider})`,
        status: 'fail',
        detail: error instanceof Error ? error.message : String(error),
        hint: hintForProvider(config.provider),
      });
    } finally {
      deadline.dispose();
    }
  }

  const model = activeModel(config);
  checks.push({
    label: 'Model',
    status: 'ok',
    detail: `${model} · ${activeContextWindow(config).toLocaleString()} token window · ${
      pricingFor(model) !== undefined ? 'pricing known' : 'pricing unknown, cost not estimated'
    }`,
  });

  // ── Other configured providers, so switching is one command away ──────
  for (const entry of providers.filter((candidate) => !candidate.active)) {
    checks.push({
      label: `  ${entry.label}`,
      status: entry.ready ? 'ok' : 'warn',
      detail: entry.ready ? entry.detail : entry.detail,
    });
  }

  // ── External tooling ──────────────────────────────────────────────────
  for (const [label, command, args, required] of [
    ['git', 'git', ['--version'], true],
    ['gh (optional)', 'gh', ['--version'], false],
  ] as const) {
    try {
      const { stdout } = await execFileAsync(command, [...args], { timeout: 5_000 });
      checks.push({ label, status: 'ok', detail: stdout.split('\n')[0] ?? 'present' });
    } catch {
      checks.push({
        label,
        status: required ? 'fail' : 'warn',
        detail: 'not found on PATH',
        ...(required ? { hint: 'Install git — the git tools and workflows require it.' } : {}),
      });
    }
  }

  // ── Workspace ─────────────────────────────────────────────────────────
  const guard = await WorkspaceGuard.create(app.workspaceRoot, false);
  const trusted = await app.trust.isTrusted(guard.root);
  checks.push({
    label: 'Workspace',
    status: trusted || !config.security.requireWorkspaceTrust ? 'ok' : 'warn',
    detail: `${guard.root}${trusted ? ' (trusted)' : ' (not yet trusted)'}`,
    ...(trusted ? {} : { hint: 'You will be asked to approve it on first use.' }),
  });
  checks.push({
    label: 'Confinement',
    status: config.security.confineToWorkspace ? 'ok' : 'warn',
    detail: config.security.confineToWorkspace
      ? 'file tools are restricted to the workspace'
      : 'DISABLED — file tools can reach the whole filesystem',
    ...(config.security.confineToWorkspace
      ? {}
      : { hint: 'Re-enable with `ares config set security.confineToWorkspace true`.' }),
  });

  // ── Integrations ──────────────────────────────────────────────────────
  const integrations: readonly [string, boolean, string][] = [
    ['Jira', config.jira.token !== undefined && config.jira.baseUrl !== undefined, 'ares config set jira.baseUrl / jira.email / jira.token'],
    ['GitHub', config.github.token !== undefined, 'ares config set github.token <PAT>'],
    ['Azure DevOps', config.azureDevOps.pat !== undefined, 'ares config set azureDevOps.orgUrl / azureDevOps.pat'],
  ];
  for (const [label, configured, hint] of integrations) {
    checks.push({
      label: `${label} integration`,
      status: 'ok',
      detail: configured ? 'configured' : 'not configured (optional)',
      ...(configured ? {} : { hint }),
    });
  }

  // ── MCP servers ───────────────────────────────────────────────────────
  const servers = Object.entries(config.mcpServers).filter(([, server]) => server.enabled);
  if (servers.length === 0) {
    checks.push({ label: 'MCP servers', status: 'ok', detail: 'none configured' });
  } else {
    const registry = new ToolRegistry({
      defaultTimeoutMs: config.tools.timeoutMs,
      maxResultChars: config.tools.maxResultChars,
      logger: app.logger,
    });
    const manager = new McpManager(registry, app.logger);
    try {
      const reports = await manager.connectAll(config);
      for (const report of reports) {
        checks.push({
          label: `  mcp/${report.name}`,
          status: report.connected ? 'ok' : 'fail',
          detail: report.connected ? `${report.toolCount} tool(s) — ${report.detail}` : report.detail,
        });
      }
    } finally {
      await manager.disconnectAll();
    }
  }

  printChecks(checks, palette, out);

  const failures = checks.filter((check) => check.status === 'fail').length;
  const warnings = checks.filter((check) => check.status === 'warn').length;
  out('');
  if (failures > 0) {
    out(palette.error(`${failures} problem(s) need attention${warnings > 0 ? `, ${warnings} warning(s)` : ''}.`));
    out('');
    return 1;
  }
  out(
    warnings > 0
      ? palette.warning(`Ready, with ${warnings} warning(s).`)
      : palette.success('Everything checks out.'),
  );
  out('');
  return 0;
}

function printChecks(
  checks: readonly Check[],
  palette: ReturnType<typeof createPalette>,
  out: (text: string) => void,
): void {
  const width = Math.max(...checks.map((check) => check.label.length));
  for (const check of checks) {
    const icon =
      check.status === 'ok'
        ? palette.success(SYMBOLS.check)
        : check.status === 'warn'
          ? palette.warning(SYMBOLS.warning)
          : palette.error(SYMBOLS.cross);
    out(`  ${icon} ${check.label.padEnd(width)}  ${check.detail}`);
    if (check.hint !== undefined) out(`    ${' '.repeat(width)}  ${palette.dim(check.hint)}`);
  }
}

function hintForProvider(provider: string): string {
  switch (provider) {
    case 'ollama':
      return 'Start it with `ollama serve`, then pull a model: `ollama pull llama3.1`.';
    case 'ollama-cloud':
      return 'Check the key with `ares config get ollamaCloud.apiKey`.';
    case 'bedrock':
      return 'Verify credentials with `aws sts get-caller-identity`, and model access in the Bedrock console.';
    case 'gateway':
      return 'Confirm the gateway URL responds to GET /health.';
    default:
      return 'Check the provider configuration.';
  }
}
