import type { AgentCallbacks } from '../../agent/loop.js';
import type { PermissionRequest, PermissionResponse } from '../../agent/permissions.js';
import type { ToolRisk } from '../../domain/tool.js';
import { formatUserError } from '../../kernel/errors.js';
import { createAuditLog } from '../../session/audit-log.js';
import { buildAgentSession, ensureWorkspaceTrusted, type AppContext } from '../bootstrap.js';
import { createPalette, resolveColorEnabled, SYMBOLS } from '../render/theme.js';
import { renderTrustPrompt } from './trust-prompt.js';

/**
 * `ares run "<prompt>"` — one non-interactive request.
 *
 * The previous implementation's permission handler was:
 *
 *     async onPermissionRequest() { return { answer: 'allow' } }
 *
 * with a stderr line reading "Auto-allowing: …". So `ares run "clean up this
 * repo"` would execute `rm -rf` unattended with no way to prevent it. That is a
 * remote-code-execution primitive driven by a language model.
 *
 * Here, non-interactive mode auto-approves *writes* (there is nobody to ask, and
 * writes are journalled and undoable) but **refuses** `execute` and
 * `destructive` unless the user opted in with `--allow-commands` /
 * `--allow-destructive`. A refusal is fed back to the model as a tool error, so
 * it adapts or reports what it could not do — the run still completes, it just
 * cannot silently destroy anything.
 *
 * Model output goes to stdout; everything else to stderr, so `ares run ... > out.md`
 * captures exactly the answer.
 */

export interface RunOptions {
  /** Permit shell command execution. */
  readonly allowCommands?: boolean;
  /** Permit irreversible actions (force push, destructive shell, commits). */
  readonly allowDestructive?: boolean;
  /** Emit the final answer only, suppressing tool progress on stderr. */
  readonly quiet?: boolean;
}

export async function runCommand(app: AppContext, prompt: string, options: RunOptions): Promise<number> {
  await ensureWorkspaceTrusted(app, (workspace) => renderTrustPrompt(workspace));

  const config = await app.config.load();
  const palette = createPalette(resolveColorEnabled(config.ui.color, process.stderr));

  const ceiling: ToolRisk = options.allowDestructive === true
    ? 'destructive'
    : options.allowCommands === true
      ? 'execute'
      : 'write';

  const prompter = async (request: PermissionRequest): Promise<PermissionResponse> => {
    // `promptAbove` already auto-approves everything at or below `ceiling`, so
    // reaching here means the request exceeds what was permitted.
    const flag = request.risk === 'destructive' ? '--allow-destructive' : '--allow-commands';
    process.stderr.write(
      `${palette.warning(SYMBOLS.cross)} refused ${request.summary}\n` +
        `  ${request.reasons.join('; ') || `requires ${request.risk} permission`}\n` +
        `  Re-run with ${flag} to permit this.\n`,
    );
    return {
      answer: 'deny',
      note: `This is a non-interactive run. Actions at "${request.risk}" risk are not permitted; re-running with ${flag} would allow it. Continue without this step and say what you could not do.`,
    };
  };

  const session = await buildAgentSession({
    app,
    mode: 'oneshot',
    prompter,
    promptAbove: ceiling,
  });

  const callbacks: AgentCallbacks = {
    onStreamEvent: (event) => {
      if (event.type === 'text_delta') process.stdout.write(event.text);
    },
    onIteration: () => {},
    onNotice: (message) => {
      if (options.quiet !== true) process.stderr.write(`${palette.dim(`  ${message}`)}\n`);
    },
    onToolStart: (event) => {
      if (options.quiet !== true) {
        process.stderr.write(`${palette.dim(`  ${SYMBOLS.pending} ${event.summary}`)}\n`);
      }
    },
    onToolFinish: (event) => {
      if (options.quiet === true) return;
      const icon = event.result.isError ? palette.error(SYMBOLS.cross) : palette.success(SYMBOLS.check);
      process.stderr.write(`  ${icon} ${palette.dim(event.summary)}\n`);
    },
  };

  const audit = createAuditLog(session.guard.root);
  void audit.logEvent(`Run command — provider: ${session.provider.id}, model: ${session.provider.model}`);
  void audit.logUserMessage(prompt);

  try {
    const startedAt = Date.now();
    const outcome = await session.loop.run(prompt, callbacks);
    process.stdout.write('\n');

    // Audit: capture the run result
    void audit.logAssistantResponse({
      content: '(see stdout for full output)',
      usage: outcome.usage,
      model: session.provider.model,
      provider: session.provider.id,
      turnDurationMs: Date.now() - startedAt,
      toolCalls: outcome.toolCalls,
      status: outcome.status,
      measured: outcome.usageMeasured,
    });

    switch (outcome.status) {
      case 'completed':
        return 0;
      case 'aborted':
        process.stderr.write(`${palette.warning('Interrupted.')}\n`);
        return 130;
      case 'budget_exhausted':
      case 'stalled':
        process.stderr.write(
          `${palette.warning(`Stopped early (${outcome.status.replace('_', ' ')}) after ${outcome.iterations} steps.`)}\n`,
        );
        // Non-zero: a caller in a script must be able to tell a complete run from
        // a truncated one. The previous implementation exited 0 regardless.
        return 2;
      case 'failed':
        process.stderr.write(
          `${palette.error(formatUserError(outcome.error, { debug: app.options.debug === true }))}\n`,
        );
        return 1;
    }
  } finally {
    await session.dispose();
  }
}
