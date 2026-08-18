import { toolResult, type ToolResultBlock, type ToolUseBlock } from '../domain/message.js';
import type { ToolContext, ToolResult } from '../domain/tool.js';
import type { Logger } from '../kernel/logger.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { PermissionBroker } from './permissions.js';

/**
 * Executes the tool calls produced by one model turn.
 *
 * Responsibilities pulled out of the previous 130-line `executeTools` method:
 * permission gating, read caching, result conversion and observability. That
 * method interleaved all four with the cache logic inlined twice and the
 * work-directory injection applied at three different points, which is why
 * `edit_file` and `append_file` ended up resolving paths differently from
 * `read_file` and `write_file`.
 *
 * Path resolution is no longer this layer's concern at all: every filesystem
 * tool resolves through the injected `WorkspaceGuard`, so there is exactly one
 * code path and it cannot be bypassed.
 */

export interface ToolCallEvent {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly input: Readonly<Record<string, unknown>>;
}

export interface ToolResultEvent extends ToolCallEvent {
  readonly result: ToolResult;
  readonly durationMs: number;
  readonly fromCache: boolean;
}

export interface ToolExecutorCallbacks {
  onToolStart(event: ToolCallEvent): void;
  onToolFinish(event: ToolResultEvent): void;
}

export interface ExecutionSummary {
  readonly results: readonly ToolResultBlock[];
  /** True when every call was answered from cache — no real work happened. */
  readonly allCached: boolean;
  /** True when at least one call was denied by the user. */
  readonly anyDenied: boolean;
  readonly failures: number;
}

export interface ToolExecutorOptions {
  readonly registry: ToolRegistry;
  readonly permissions: PermissionBroker;
  readonly logger: Logger;
  /** Ceiling for shell commands specifically, which need longer than other tools. */
  readonly commandTimeoutMs: number;
}

/**
 * Read-through cache for idempotent reads within a turn.
 *
 * Invalidated by any write to the same path. The previous implementation cached
 * only `read_file` and invalidated on `write_file`/`edit_file`/`append_file` by
 * scanning every key with `startsWith`, but it keyed the cache on the *injected*
 * path while invalidating on the *raw* path — so after an edit the stale entry
 * survived whenever the model had supplied a relative path, and the agent went
 * on reasoning about the pre-edit contents.
 */
class ReadCache {
  #entries = new Map<string, string>();
  #missing = new Set<string>();

  key(name: string, input: Readonly<Record<string, unknown>>): string | undefined {
    if (name !== 'read_file') return undefined;
    const path = input['path'];
    if (typeof path !== 'string') return undefined;
    const offset = input['offset'];
    const limit = input['limit'];
    return `${path}|${typeof offset === 'number' ? offset : ''}|${typeof limit === 'number' ? limit : ''}`;
  }

  get(key: string): string | undefined {
    return this.#entries.get(key);
  }

  knownMissing(key: string): boolean {
    return this.#missing.has(key);
  }

  store(key: string, content: string, isError: boolean): void {
    if (isError) this.#missing.add(key);
    else this.#entries.set(key, content);
  }

  /** Invalidate every cached range for a path, plus any negative entry. */
  invalidate(path: string): void {
    const prefix = `${path}|`;
    for (const key of [...this.#entries.keys()]) {
      if (key.startsWith(prefix)) this.#entries.delete(key);
    }
    for (const key of [...this.#missing]) {
      if (key.startsWith(prefix)) this.#missing.delete(key);
    }
  }

  clear(): void {
    this.#entries.clear();
    this.#missing.clear();
  }
}

export class ToolExecutor {
  #cache = new ReadCache();

  constructor(private readonly options: ToolExecutorOptions) {}

  /** Clear per-conversation state. Called on `/clear`. */
  reset(): void {
    this.#cache.clear();
  }

  async run(
    calls: readonly ToolUseBlock[],
    context: ToolContext,
    callbacks: ToolExecutorCallbacks,
  ): Promise<ExecutionSummary> {
    const results: ToolResultBlock[] = [];
    let cached = 0;
    let anyDenied = false;
    let failures = 0;

    for (const call of calls) {
      // An abort part-way through a batch must still produce a result for every
      // remaining call, or the transcript's tool pairing breaks and the *next*
      // provider request is rejected.
      if (context.signal.aborted) {
        results.push(toolResult(call.id, call.name, 'Interrupted by the user before this ran.', true));
        continue;
      }

      const summary = this.options.registry.summarise(call.name, call.input);
      const event: ToolCallEvent = { id: call.id, name: call.name, summary, input: call.input };
      const startedAt = Date.now();

      // ── Cache ───────────────────────────────────────────────────────────
      const cacheKey = this.#cache.key(call.name, call.input);
      if (cacheKey !== undefined) {
        if (this.#cache.knownMissing(cacheKey)) {
          const content = `File not found: ${String(call.input['path'])} (already attempted this turn). Use \`glob\` to find the correct path instead of guessing.`;
          callbacks.onToolStart(event);
          const result: ToolResult = { content, isError: true };
          callbacks.onToolFinish({ ...event, result, durationMs: 0, fromCache: true });
          results.push(toolResult(call.id, call.name, content, true));
          cached++;
          failures++;
          continue;
        }
        const hit = this.#cache.get(cacheKey);
        if (hit !== undefined) {
          callbacks.onToolStart(event);
          const result: ToolResult = { content: hit, isError: false };
          callbacks.onToolFinish({ ...event, result, durationMs: 0, fromCache: true });
          results.push(toolResult(call.id, call.name, hit, false));
          cached++;
          continue;
        }
      }

      // ── Permission ──────────────────────────────────────────────────────
      const risk = this.options.registry.riskOf(call.name, call.input);
      const decision = await this.options.permissions.authorise(call.name, call.input, risk, summary);
      if (!decision.allowed) {
        anyDenied = true;
        const content = decision.denialReason ?? 'Denied by the user.';
        callbacks.onToolStart(event);
        callbacks.onToolFinish({
          ...event,
          result: { content, isError: true },
          durationMs: 0,
          fromCache: false,
        });
        results.push(toolResult(call.id, call.name, content, true));
        continue;
      }

      // ── Execute ─────────────────────────────────────────────────────────
      callbacks.onToolStart(event);
      const timeoutMs = call.name === 'execute_command' ? this.options.commandTimeoutMs : undefined;
      const result = await this.options.registry.execute(call.name, call.input, {
        context,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      const durationMs = Date.now() - startedAt;

      // The user's note is prepended so the model sees the guidance that came
      // with the approval, rather than it being silently dropped.
      const content =
        decision.note !== undefined
          ? `[The user approved this and added: ${decision.note}]\n\n${result.content}`
          : result.content;

      if (result.isError) failures++;

      callbacks.onToolFinish({ ...event, result: { ...result, content }, durationMs, fromCache: false });
      results.push(toolResult(call.id, call.name, content, result.isError));

      // ── Cache maintenance ───────────────────────────────────────────────
      if (cacheKey !== undefined) this.#cache.store(cacheKey, content, result.isError);
      if (!result.isError && isMutation(call.name)) {
        const path = call.input['path'];
        if (typeof path === 'string') this.#cache.invalidate(path);
      }
      // A shell command can change anything, so no read may be trusted after it.
      if (!result.isError && call.name === 'execute_command') this.#cache.clear();
    }

    return {
      results,
      allCached: cached > 0 && cached === calls.length,
      anyDenied,
      failures,
    };
  }
}

function isMutation(toolName: string): boolean {
  return toolName === 'write_file' || toolName === 'edit_file' || toolName === 'append_file';
}
