import type { McpServerConfig } from '../../config/schema.js';
import { invalidArgument } from '../../kernel/errors.js';
import { McpManager } from '../../mcp/manager.js';
import { ToolRegistry } from '../../tools/registry.js';
import type { AppContext } from '../bootstrap.js';
import { createPalette, resolveColorEnabled, SYMBOLS } from '../render/theme.js';

/**
 * `ares mcp` — manage MCP server registrations.
 *
 * Changes over the previous command:
 *  - **No interactive readline path.** It had an `mcp setup` subcommand that
 *    prompted for a Jira URL, email and API token on stdin with `readline`,
 *    echoing the token to the terminal, and wrote them into an MCP server's `env`.
 *    Credentials now go through `ares config` (masked, mode 0600) and are
 *    referenced by the server entry.
 *  - **`env` values are masked when listing.** It printed the env *keys* but the
 *    `mcp list` output combined with a plain `config list` exposed the values.
 *  - **`enabled` and `trusted` are first-class**, so a server can be turned off
 *    without deleting it, and only an explicitly trusted server gets reduced
 *    permission prompting.
 */
export async function mcpCommand(
  app: AppContext,
  action: string | undefined,
  name: string | undefined,
  rest: readonly string[],
): Promise<number> {
  const palette = createPalette(resolveColorEnabled('auto'));
  const out = (text: string): void => {
    process.stdout.write(`${text}\n`);
  };
  const config = await app.config.load();

  switch (action) {
    case undefined:
    case 'list': {
      const entries = Object.entries(config.mcpServers);
      if (entries.length === 0) {
        out('No MCP servers configured.');
        out('');
        out(palette.dim('Add one:  ares mcp add <name> <command> [args...]'));
        out(palette.dim('Example:  ares mcp add fs npx -y @modelcontextprotocol/server-filesystem .'));
        return 0;
      }
      for (const [server, entry] of entries) {
        const state = entry.enabled ? (entry.trusted ? 'enabled, trusted' : 'enabled') : 'disabled';
        out(`${palette.brand(SYMBOLS.bullet)} ${palette.bold(server)} ${palette.dim(`(${state})`)}`);
        out(`    command  ${[entry.command, ...entry.args].join(' ')}`);
        if (entry.cwd !== undefined) out(`    cwd      ${entry.cwd}`);
        const envKeys = Object.keys(entry.env);
        if (envKeys.length > 0) out(`    env      ${envKeys.map((key) => `${key}=***`).join(' ')}`);
      }
      return 0;
    }

    case 'add': {
      const command = rest[0];
      if (name === undefined || command === undefined) {
        throw invalidArgument(
          'Usage: ares mcp add <name> <command> [args...]',
          'Example: ares mcp add fs npx -y @modelcontextprotocol/server-filesystem .',
        );
      }
      if (config.mcpServers[name] !== undefined) {
        throw invalidArgument(
          `An MCP server named "${name}" already exists.`,
          `Remove it first: ares mcp remove ${name}`,
        );
      }
      const entry: McpServerConfig = {
        command,
        args: rest.slice(1),
        env: {},
        enabled: true,
        trusted: false,
        startupTimeoutMs: 20_000,
      };
      await app.config.set(`mcpServers.${name}`, entry);
      out(`${palette.success(SYMBOLS.check)} Added MCP server "${name}".`);
      out(palette.dim('  It connects on the next `ares chat`. Verify now with:'));
      out(palette.dim(`    ares mcp test ${name}`));
      out(
        palette.dim(
          '  Its tools will require your approval on each call. If you trust the server, run:',
        ),
      );
      out(palette.dim(`    ares config set mcpServers.${name}.trusted true`));
      return 0;
    }

    case 'remove': {
      if (name === undefined) throw invalidArgument('Usage: ares mcp remove <name>');
      if (config.mcpServers[name] === undefined) {
        throw invalidArgument(`No MCP server named "${name}".`);
      }
      await app.config.unset(`mcpServers.${name}`);
      out(`${palette.success(SYMBOLS.check)} Removed "${name}".`);
      return 0;
    }

    case 'enable':
    case 'disable': {
      if (name === undefined) throw invalidArgument(`Usage: ares mcp ${action} <name>`);
      if (config.mcpServers[name] === undefined) {
        throw invalidArgument(`No MCP server named "${name}".`);
      }
      await app.config.set(`mcpServers.${name}.enabled`, action === 'enable');
      out(`${palette.success(SYMBOLS.check)} ${name} ${action}d.`);
      return 0;
    }

    case 'env': {
      if (name === undefined || rest.length === 0) {
        throw invalidArgument(
          'Usage: ares mcp env <name> KEY=VALUE [KEY=VALUE...]',
          'Values are stored in the config file (mode 0600) and never printed back.',
        );
      }
      const existing = config.mcpServers[name];
      if (existing === undefined) throw invalidArgument(`No MCP server named "${name}".`);

      const env = { ...existing.env };
      for (const pair of rest) {
        const separator = pair.indexOf('=');
        if (separator <= 0) {
          throw invalidArgument(`"${pair}" is not in KEY=VALUE form.`);
        }
        env[pair.slice(0, separator)] = pair.slice(separator + 1);
      }
      await app.config.set(`mcpServers.${name}.env`, env);
      out(`${palette.success(SYMBOLS.check)} Updated environment for "${name}":`);
      for (const key of Object.keys(env)) out(`    ${key}=***`);
      return 0;
    }

    case 'test': {
      if (name === undefined) throw invalidArgument('Usage: ares mcp test <name>');
      const entry = config.mcpServers[name];
      if (entry === undefined) throw invalidArgument(`No MCP server named "${name}".`);

      out(`Connecting to "${name}"…`);
      const registry = new ToolRegistry({
        defaultTimeoutMs: config.tools.timeoutMs,
        maxResultChars: config.tools.maxResultChars,
        logger: app.logger,
      });
      const manager = new McpManager(registry, app.logger);
      try {
        const reports = await manager.connectAll({
          ...config,
          // Test exactly one server, whatever else is configured.
          mcpServers: { [name]: { ...entry, enabled: true } },
        });
        const report = reports[0];
        if (report === undefined || !report.connected) {
          out(`${palette.error(SYMBOLS.cross)} ${report?.detail ?? 'no response'}`);
          return 1;
        }
        out(`${palette.success(SYMBOLS.check)} Connected — ${report.detail}`);
        out(`  ${report.toolCount} tool(s):`);
        for (const tool of registry.list()) {
          out(`    ${palette.dim(tool.risk.padEnd(11))} ${tool.name}`);
        }
        return 0;
      } finally {
        await manager.disconnectAll();
      }
    }

    default:
      throw invalidArgument(
        `Unknown mcp action "${action}".`,
        'Available: list, add, remove, enable, disable, env, test.',
      );
  }
}
