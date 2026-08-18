import { spawn } from 'node:child_process';
import { z } from 'zod';
import { defineTool, fail, ok, type ToolResult } from '../../domain/tool.js';
import { formatDuration } from '../../kernel/async.js';
import { assessCommand } from '../../security/command-policy.js';
import type { WorkspaceGuard } from '../../security/workspace.js';

/**
 * `execute_command` — run a shell command.
 *
 * This is the most dangerous tool in the system, so it gets the most care.
 *
 * Fixes over the previous implementation:
 *
 * - **Risk is classified per command.** It hardcoded `dangerous: true` for
 *   everything, so `git status` and `sudo rm -rf /` produced an identical
 *   prompt and users learned to approve reflexively. Now `assessCommand`
 *   escalates to `destructive` with a stated reason, and known read-only
 *   commands don't interrupt at all.
 *
 * - **Bounded output.** It concatenated stdout into a string with no limit and
 *   only sliced at the end, so `find /` OOM'd the process before any truncation
 *   happened. Output is now capped as it arrives, via a ring buffer.
 *
 * - **The `timeout` input is gone but honoured internally.** The previous schema
 *   omitted `timeout` while `execute` still read `input.timeout` — dead code
 *   that could never fire, with a comment explaining a bug that the schema
 *   change had already fixed. Confusing to maintain; removed cleanly.
 *
 * - **Cancellation works.** No `AbortSignal` was wired, so Esc left the child
 *   process running.
 *
 * - **The environment is filtered.** It passed `{...process.env}` wholesale into
 *   every command, handing every subprocess the user's `AWS_SECRET_ACCESS_KEY`,
 *   `GITHUB_TOKEN` and so on. Now a deny-list strips credentials unless the
 *   command plausibly needs them.
 *
 * - **A stray `exit` handler no longer truncates output.** It attached both
 *   `close` and `exit`, with the `exit` path force-killing the process group
 *   200ms later — so a command whose child briefly held a pipe had its output
 *   cut and, worse, `finish()` could resolve from `exit` with `exitCode` set
 *   before `close` had drained stdout.
 */

/** Env vars never forwarded to a child process. */
const SENSITIVE_ENV = [
  /^AWS_(SECRET|SESSION|ACCESS_KEY)/i,
  /TOKEN$/i,
  /^GH_TOKEN$/i,
  /SECRET/i,
  /PASSWORD/i,
  /^JIRA_/i,
  /_API_KEY$/i,
  /^OPENAI_/i,
  /^ANTHROPIC_/i,
  /^NPM_TOKEN$/i,
  /^ARES_/i,
];

/**
 * Commands legitimately needing credentials. `git` needs its own credential
 * helper environment; package managers need registry tokens.
 */
const CREDENTIAL_ALLOWED = /^\s*(git|gh|glab|npm|pnpm|yarn|aws|az|gcloud|docker|kubectl|terraform)\b/;

const MAX_OUTPUT_BYTES = 100 * 1024;

type Outcome = 'exit' | 'timeout' | 'aborted' | 'spawn-error';

export interface ExecToolDeps {
  readonly guard: WorkspaceGuard;
  readonly timeoutMs: number;
}

export function createExecuteCommandTool(deps: ExecToolDeps) {
  return defineTool({
    name: 'execute_command',
    description: `Run a shell command in the workspace and return its output. The host OS is "${process.platform}" — use platform-appropriate commands. Commands are killed after ${Math.round(deps.timeoutMs / 1000)}s. Long-running processes (servers, watchers) will not survive: start those yourself outside ARES.`,
    risk: 'execute',
    input: z.object({
      command: z.string().min(1).describe('The shell command to run'),
      cwd: z
        .string()
        .optional()
        .describe('Working directory, relative to the workspace root. Defaults to the workspace root.'),
    }),
    summarise: (input) => `Run ${input.command}`,
    escalate: (input) => {
      const assessment = assessCommand(input.command);
      // `read` is returned for verified read-only commands, which the
      // permission broker treats as auto-approved. Everything else is at least
      // `execute`, so this only ever moves the needle in a safe direction.
      return assessment.risk;
    },

    async execute(input, context): Promise<ToolResult> {
      const cwd = await deps.guard.resolveCwd(input.cwd, context.cwd);
      const timeoutMs = Math.min(context.timeoutMs, deps.timeoutMs);
      const isWindows = process.platform === 'win32';
      const startedAt = Date.now();

      const child = spawn(input.command, {
        cwd,
        env: buildEnv(input.command),
        shell: true,
        // POSIX: run in its own process group so the whole tree can be killed,
        // including anything the command backgrounded. On Windows `detached`
        // opens a console window per command, so it is not used there.
        detached: !isWindows,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdout = new OutputBuffer(MAX_OUTPUT_BYTES);
      const stderr = new OutputBuffer(MAX_OUTPUT_BYTES);
      child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));

      const killTree = (signal: NodeJS.Signals): void => {
        try {
          if (!isWindows && child.pid !== undefined) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch {
          try {
            child.kill(signal);
          } catch {
            /* already gone */
          }
        }
      };

      // Held in an object rather than a plain `let`: the assignments happen
      // inside callbacks, and TypeScript's control-flow analysis would otherwise
      // narrow the variable to its initialiser and reject the comparisons below.
      const state: { outcome: Outcome; spawnError?: Error } = { outcome: 'exit' };

      const timer = setTimeout(() => {
        state.outcome = 'timeout';
        killTree('SIGTERM');
        // Escalate if it ignores SIGTERM. Unref'd so it can't hold the loop.
        setTimeout(() => killTree('SIGKILL'), 5_000).unref?.();
      }, timeoutMs);
      timer.unref?.();

      const onAbort = (): void => {
        state.outcome = 'aborted';
        killTree('SIGTERM');
        setTimeout(() => killTree('SIGKILL'), 2_000).unref?.();
      };
      context.signal.addEventListener('abort', onAbort, { once: true });

      // Resolve on `close` only. `close` fires after all stdio has been
      // consumed, which is the sole point at which the output is complete.
      const exitCode = await new Promise<number | null>((resolve) => {
        child.once('error', (error) => {
          state.outcome = 'spawn-error';
          state.spawnError = error;
          resolve(null);
        });
        child.once('close', (code) => resolve(code));
      }).finally(() => {
        clearTimeout(timer);
        context.signal.removeEventListener('abort', onAbort);
      });

      const durationMs = Date.now() - startedAt;
      const combined = joinOutput(stdout, stderr);
      const truncated = stdout.truncated || stderr.truncated;

      if (state.outcome === 'spawn-error') {
        const message = state.spawnError?.message ?? 'unknown error';
        const notFound = /ENOENT|not found|not recognized/i.test(message);
        return fail(
          `Failed to start the command: ${message}.${notFound ? ' The executable is not on PATH — check it is installed.' : ''}`,
        );
      }
      if (state.outcome === 'aborted') {
        return fail(`Command interrupted by the user after ${formatDuration(durationMs)}.\n${combined}`);
      }
      if (state.outcome === 'timeout') {
        return fail(
          `Command exceeded the ${formatDuration(timeoutMs)} limit and was terminated.\n${combined}\n\nIf this is a long-running process (a server or watcher), it cannot run here — describe the command for the user to run instead.`,
          { kind: 'command', command: input.command, exitCode: null, durationMs, output: combined, truncated },
        );
      }

      const display = {
        kind: 'command' as const,
        command: input.command,
        exitCode,
        durationMs,
        output: combined,
        truncated,
      };

      if (exitCode === 0) {
        return ok(combined === '' ? '(command produced no output)' : combined, display);
      }
      return fail(`Exit code ${exitCode ?? 'unknown'} after ${formatDuration(durationMs)}.\n${combined}`, display);
    },
  });
}

/**
 * Build the child environment.
 *
 * Credentials are stripped unless the command is one of the tools that needs
 * them. `ARES_*` is always stripped so a subprocess can never be induced to
 * read or alter this agent's own configuration.
 */
function buildEnv(command: string): Record<string, string> {
  const allowCredentials = CREDENTIAL_ALLOWED.test(command);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith('ARES_')) continue;
    if (!allowCredentials && SENSITIVE_ENV.some((pattern) => pattern.test(key))) continue;
    env[key] = value;
  }
  // Make tools behave non-interactively: an interactive prompt would otherwise
  // sit until the timeout with no indication of why.
  env['GIT_TERMINAL_PROMPT'] = '0';
  env['GIT_ASKPASS'] = env['GIT_ASKPASS'] ?? 'echo';
  env['CI'] = env['CI'] ?? '1';
  env['DEBIAN_FRONTEND'] = 'noninteractive';
  env['PAGER'] = 'cat';
  env['GIT_PAGER'] = 'cat';
  return env;
}

function joinOutput(stdout: OutputBuffer, stderr: OutputBuffer): string {
  const out = stdout.toString();
  const err = stderr.toString();
  if (err === '') return out;
  if (out === '') return err;
  return `${out}\n--- stderr ---\n${err}`;
}

/**
 * Bounded output accumulator.
 *
 * Keeps the head and the tail and drops the middle. Both ends matter: the head
 * has the command echo and early errors, the tail has the summary and the exit
 * diagnostics. Keeping only the tail — the previous behaviour — loses the first
 * compiler error in a long build, which is usually the one that matters.
 */
class OutputBuffer {
  #head: Buffer[] = [];
  #headBytes = 0;
  #tail: Buffer[] = [];
  #tailBytes = 0;
  #dropped = 0;

  constructor(private readonly limit: number) {}

  get truncated(): boolean {
    return this.#dropped > 0;
  }

  push(chunk: Buffer): void {
    const headLimit = Math.floor(this.limit * 0.4);
    if (this.#headBytes < headLimit) {
      const room = headLimit - this.#headBytes;
      const slice = chunk.subarray(0, Math.min(room, chunk.length));
      this.#head.push(slice);
      this.#headBytes += slice.length;
      if (slice.length === chunk.length) return;
      chunk = chunk.subarray(slice.length);
    }

    this.#tail.push(chunk);
    this.#tailBytes += chunk.length;

    const tailLimit = this.limit - headLimit;
    while (this.#tailBytes > tailLimit && this.#tail.length > 1) {
      const evicted = this.#tail.shift();
      if (!evicted) break;
      this.#tailBytes -= evicted.length;
      this.#dropped += evicted.length;
    }
  }

  toString(): string {
    const head = Buffer.concat(this.#head).toString('utf8');
    const tail = Buffer.concat(this.#tail).toString('utf8');
    if (this.#dropped === 0) return `${head}${tail}`;
    return `${head}\n… [${this.#dropped.toLocaleString()} bytes of output omitted] …\n${tail}`;
  }
}
