import type { z } from 'zod';
import {
  RISK_ORDER,
  eraseTool,
  fail,
  type ErasedTool,
  type Tool,
  type ToolContext,
  type ToolResult,
  type ToolRisk,
  type ToolSpec,
} from '../domain/tool.js';
import { withTimeout } from '../kernel/async.js';
import { AresError, toAresError } from '../kernel/errors.js';
import type { Logger } from '../kernel/logger.js';
import { zodToJsonSchema } from './json-schema.js';

/**
 * Tool registry: registration, schema generation, validated dispatch.
 *
 * Behaviour the previous registry lacked, each of which was a live problem:
 *
 * - **Timeouts.** `execute` awaited the tool forever. A `grep` over a huge tree
 *   or an MCP tool that never answered hung the whole session with no way out
 *   but Ctrl+C.
 * - **Result size limits.** A tool could return a 10 MB string straight into
 *   the transcript, blowing the context window on a single call. Results are
 *   truncated with an explicit, machine-readable marker so the model knows to
 *   narrow its request rather than assuming it saw everything.
 * - **Duplicate-name rejection.** `tools.set(name, tool)` silently overwrote,
 *   so an MCP server exposing `read_file` could shadow the built-in. Names are
 *   now unique, and MCP tools are namespaced besides.
 * - **Structured errors.** Every failure became the string
 *   `"Tool error: <message>"`, losing whether it was bad input, a missing tool
 *   or a genuine runtime fault.
 * - **Cancellation.** Tools receive an `AbortSignal`.
 */

export interface ToolRegistryOptions {
  readonly defaultTimeoutMs: number;
  readonly maxResultChars: number;
  readonly logger: Logger;
}

export interface ExecuteOptions {
  readonly context: ToolContext;
  /** Overrides the registry default for this call (shell commands use a higher one). */
  readonly timeoutMs?: number;
}

export class ToolRegistry {
  #tools = new Map<string, ErasedTool>();

  constructor(private readonly options: ToolRegistryOptions) {}

  register<Schema extends z.ZodObject<z.ZodRawShape>>(tool: Tool<Schema>): void {
    if (this.#tools.has(tool.name)) {
      throw new AresError(`A tool named "${tool.name}" is already registered.`, {
        code: 'INTERNAL',
        hint: 'Tool names must be unique. MCP tools are namespaced as `<server>__<tool>`.',
      });
    }
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(tool.name)) {
      // Provider function-calling APIs reject names outside this shape; catching
      // it at registration beats a 400 on the first request that includes it.
      throw new AresError(`Invalid tool name "${tool.name}".`, {
        code: 'INTERNAL',
        hint: 'Use 1-64 characters: letters, digits, underscore or hyphen, starting with a letter.',
      });
    }
    this.#tools.set(tool.name, eraseTool(tool));
  }

  /** Register an already-erased tool, used by the MCP adapter. */
  registerErased(tool: ErasedTool): void {
    if (this.#tools.has(tool.name)) {
      throw new AresError(`A tool named "${tool.name}" is already registered.`, { code: 'INTERNAL' });
    }
    this.#tools.set(tool.name, tool);
  }

  /** Remove a tool, e.g. when an MCP server disconnects. */
  unregister(name: string): boolean {
    return this.#tools.delete(name);
  }

  get(name: string): ErasedTool | undefined {
    return this.#tools.get(name);
  }

  has(name: string): boolean {
    return this.#tools.has(name);
  }

  list(): readonly ErasedTool[] {
    return [...this.#tools.values()];
  }

  names(): readonly string[] {
    return [...this.#tools.keys()];
  }

  /** Wire-format definitions for the provider, sorted for stable prompt caching. */
  specs(): readonly ToolSpec[] {
    return this.list()
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: zodToJsonSchema(tool.input),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Effective risk of a specific invocation.
   *
   * `escalate` may only raise the tier. A tool cannot declare `destructive` and
   * then quietly downgrade itself to `read` for some inputs — the previous
   * `isDangerous()` hook could do exactly that, and returning `false` bypassed
   * the prompt entirely.
   */
  riskOf(name: string, rawInput: unknown): ToolRisk {
    const tool = this.#tools.get(name);
    if (!tool) return 'destructive';
    const declared = tool.risk;
    if (!tool.escalate) return declared;

    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) return declared;
    try {
      const escalated = tool.escalate(parsed.data);
      if (escalated === undefined) return declared;
      return RISK_ORDER[escalated] > RISK_ORDER[declared] ? escalated : declared;
    } catch {
      // A throwing `escalate` must not silently mean "safe".
      return RISK_ORDER[declared] > RISK_ORDER['execute'] ? declared : 'execute';
    }
  }

  /** One-line description of a call for the UI and the permission dialog. */
  summarise(name: string, rawInput: unknown): string {
    const tool = this.#tools.get(name);
    if (!tool) return name;
    if (!tool.summarise) return `${name}(${describeKeys(rawInput)})`;
    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) return `${name}(${describeKeys(rawInput)})`;
    try {
      return tool.summarise(parsed.data);
    } catch {
      return name;
    }
  }

  /**
   * Validate input, run the tool under a deadline, and normalise the result.
   *
   * Never throws: a tool failure is a `ToolResult` with `isError: true`, because
   * the agent loop must feed the failure back to the model as a tool result to
   * keep the transcript well-formed. Throwing would break tool_use/tool_result
   * pairing and make the next provider call invalid.
   */
  async execute(name: string, rawInput: unknown, options: ExecuteOptions): Promise<ToolResult> {
    const tool = this.#tools.get(name);
    if (!tool) {
      const suggestion = closestName(name, this.names());
      return fail(
        `Unknown tool "${name}".${suggestion !== undefined ? ` Did you mean "${suggestion}"?` : ''} Available tools: ${this.names().join(', ')}.`,
      );
    }

    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) {
      // Field-by-field feedback, because the model has to correct the call and a
      // dumped `ZodError.message` (the previous behaviour) is a JSON blob it
      // routinely misreads.
      const issues = parsed.error.issues
        .slice(0, 8)
        .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('\n');
      return fail(`Invalid arguments for ${name}:\n${issues}\n\nCorrect the arguments and call it again.`);
    }

    const timeoutMs = options.timeoutMs ?? this.options.defaultTimeoutMs;
    const startedAt = Date.now();

    try {
      const result = await withTimeout(
        timeoutMs,
        async (signal) => {
          // The tool sees a signal that fires on either user abort or deadline.
          const context: ToolContext = { ...options.context, signal, timeoutMs };
          return tool.execute(parsed.data, context);
        },
        `Tool ${name}`,
        options.context.signal,
      );

      this.options.logger.debug('Tool completed.', {
        tool: name,
        ms: Date.now() - startedAt,
        isError: result.isError,
      });
      return this.#bound(result, name);
    } catch (thrown) {
      const error = toAresError(thrown, 'TOOL_FAILED');
      if (error.code === 'AGENT_ABORTED') {
        return fail(`${name} was interrupted by the user.`);
      }
      if (error.code === 'PROVIDER_TIMEOUT') {
        return fail(
          `${name} did not finish within ${Math.round(timeoutMs / 1000)}s and was cancelled. Narrow the request, or raise \`tools.timeoutMs\`.`,
        );
      }
      this.options.logger.warn('Tool threw.', { tool: name, code: error.code, error: error.message });
      // Path escapes are a security decision; say so plainly so the model
      // corrects course instead of retrying the same escape.
      return fail(error.hint !== undefined ? `${error.message}\n${error.hint}` : error.message);
    }
  }

  /** Truncate an oversized result, keeping both ends — the tail usually matters. */
  #bound(result: ToolResult, name: string): ToolResult {
    const limit = this.options.maxResultChars;
    if (result.content.length <= limit) return result;

    const headSize = Math.floor(limit * 0.6);
    const tailSize = limit - headSize;
    const omitted = result.content.length - limit;
    const content = [
      result.content.slice(0, headSize),
      `\n\n… [${omitted.toLocaleString()} characters omitted by ARES: ${name} returned ${result.content.length.toLocaleString()} characters, over the ${limit.toLocaleString()} limit. Narrow the request — use a line range, a tighter pattern, or a more specific path.] …\n\n`,
      result.content.slice(result.content.length - tailSize),
    ].join('');

    this.options.logger.debug('Truncated oversized tool result.', {
      tool: name,
      original: result.content.length,
      limit,
    });
    return { ...result, content };
  }
}

function describeKeys(input: unknown): string {
  if (typeof input !== 'object' || input === null) return '';
  return Object.keys(input).join(', ');
}

function closestName(input: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const score = distance(input, candidate);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return bestScore <= Math.max(2, Math.floor(input.length / 3)) ? best : undefined;
}

function distance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}
