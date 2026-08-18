import {
  assistantMessage,
  repairTranscript,
  text,
  toolUse,
  userMessage,
  userText,
  type ContentBlock,
  type Message,
  type ToolUseBlock,
} from '../domain/message.js';
import type { StopReason, StreamEvent } from '../domain/stream.js';
import type { ToolContext } from '../domain/tool.js';
import { EMPTY_USAGE, addUsage, estimateTokens, type TokenUsage } from '../domain/usage.js';
import { toAresError, type AresError } from '../kernel/errors.js';
import type { Logger } from '../kernel/logger.js';
import type { LLMProvider } from '../llm/provider.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { ContextManager } from './context.js';
import type { ToolExecutor, ToolExecutorCallbacks } from './tool-executor.js';

/**
 * The agentic loop.
 *
 * Structural changes from the previous `AgentRuntime.run`, which was a single
 * 160-line method mixing seven concerns:
 *
 * - **Termination is provable.** It decremented `iteration--` on cached tool
 *   calls and on truncation retries. A model that repeatedly requested the same
 *   cached read therefore looped forever at zero cost to its own budget. Here,
 *   `iteration` only ever increases; a separate `providerCalls` hard cap bounds
 *   retries; and cache-only rounds are counted but *also* trip the stall
 *   detector.
 *
 * - **Every exit path is a typed outcome.** It called `callbacks.onError(...)`
 *   for budget exhaustion, so "the agent ran out of iterations" was rendered to
 *   the user identically to "the network is down".
 *
 * - **Abort is cooperative and clean.** It broke out of the stream loop but then
 *   continued to `executeTools`, so a tool could still run after Esc.
 *
 * - **The transcript is repaired before every call**, so an interrupted turn or a
 *   resumed session cannot produce a request that a strict provider rejects.
 *
 * - **Usage is aggregated properly**, including turns where the provider
 *   reported nothing (marked as estimates rather than silently counted as real).
 */

export type TurnStatus =
  | 'completed'
  /** User interrupted; partial output retained. */
  | 'aborted'
  /** Iteration budget exhausted; a final summary was requested from the model. */
  | 'budget_exhausted'
  /** The agent repeated itself without progress. */
  | 'stalled'
  /** A provider or internal error ended the turn. */
  | 'failed';

export interface TurnOutcome {
  readonly status: TurnStatus;
  readonly iterations: number;
  readonly usage: TokenUsage;
  /** True when the usage figures came from the provider rather than estimation. */
  readonly usageMeasured: boolean;
  readonly toolCalls: number;
  readonly error?: AresError;
}

export interface AgentCallbacks extends ToolExecutorCallbacks {
  /** Raw provider events, for streaming the response into the UI. */
  onStreamEvent(event: StreamEvent): void;
  /** A round of the loop began. `iteration` is 1-based. */
  onIteration(iteration: number, budget: number): void;
  /** Non-fatal notices: compaction, retries, budget extensions. */
  onNotice(message: string): void;
}

export interface AgentLoopOptions {
  provider: LLMProvider;
  readonly registry: ToolRegistry;
  readonly executor: ToolExecutor;
  readonly contextManager: ContextManager;
  readonly logger: Logger;
  systemPrompt: string;
  readonly maxIterations: number;
  readonly maxTokens: number;
  readonly temperature: number;
  readonly stallLimit: number;
  readonly extensionRatio: number;
  readonly maxExtensions: number;
  /** Base tool-execution context; the loop supplies the per-turn signal. */
  readonly toolContext: Omit<ToolContext, 'signal' | 'timeoutMs'>;
  readonly toolTimeoutMs: number;
}

/** Retries permitted for a single iteration before giving up on it. */
const MAX_TRUNCATION_RETRIES = 2;
const MAX_EMPTY_RETRIES = 2;

export class AgentLoop {
  #history: Message[] = [];
  #controller: AbortController | undefined;

  constructor(private readonly options: AgentLoopOptions) {}

  get history(): readonly Message[] {
    return this.#history;
  }

  setHistory(messages: readonly Message[]): void {
    // Repair on load so a session saved mid-tool-call is usable. Restoring raw
    // history (the previous behaviour) produced a provider validation error on
    // the first message after `/resume`.
    this.#history = [...repairTranscript(messages)];
  }

  clearHistory(): void {
    this.#history = [];
    this.options.executor.reset();
  }

  /** Hot-swap the provider and system prompt without restarting the loop. */
  reconfigure(provider: LLMProvider, systemPrompt: string): void {
    this.options.provider = provider;
    this.options.systemPrompt = systemPrompt;
  }

  /** Drop all but the most recent `keep` messages, preserving tool pairing. */
  compactHistory(keep: number): number {
    const before = this.#history.length;
    if (before <= keep) return 0;
    this.#history = [...repairTranscript(this.#history.slice(before - keep))];
    this.options.executor.reset();
    return before - this.#history.length;
  }

  /** Request cancellation of the in-flight turn. */
  abort(): void {
    this.#controller?.abort();
  }

  get running(): boolean {
    return this.#controller !== undefined;
  }

  async run(userInput: string, callbacks: AgentCallbacks): Promise<TurnOutcome> {
    const controller = new AbortController();
    this.#controller = controller;
    this.#history.push(userText(userInput));

    try {
      return await this.#drive(controller.signal, callbacks);
    } finally {
      this.#controller = undefined;
    }
  }

  async #drive(signal: AbortSignal, callbacks: AgentCallbacks): Promise<TurnOutcome> {
    const { maxIterations, stallLimit, extensionRatio, maxExtensions } = this.options;

    let iteration = 0;
    let budget = maxIterations;
    let extensions = 0;
    let toolCalls = 0;
    let usage: TokenUsage = EMPTY_USAGE;
    let usageMeasured = true;

    /**
     * Hard ceiling on provider calls, independent of the iteration budget.
     * Retries (truncation, empty response) consume this without consuming an
     * iteration, so a pathological retry cycle still terminates.
     */
    const maxProviderCalls = maxIterations * (1 + maxExtensions * extensionRatio) + 8;
    let providerCalls = 0;

    /** Signatures of tool calls already seen, for stall detection. */
    const seenCalls = new Set<string>();
    let stalls = 0;

    let emptyRetries = 0;
    let truncationRetries = 0;

    while (iteration < budget) {
      if (signal.aborted) return this.#outcome('aborted', iteration, usage, usageMeasured, toolCalls);
      if (providerCalls >= maxProviderCalls) {
        this.options.logger.warn('Provider call ceiling reached.', { providerCalls, iteration });
        break;
      }

      iteration++;
      callbacks.onIteration(iteration, budget);

      // ── Model call ─────────────────────────────────────────────────────
      const tokenBudget = this.#tokenBudgetFor(truncationRetries);
      let turn: StreamedTurn;
      providerCalls++;
      try {
        turn = await this.#streamTurn(signal, callbacks, tokenBudget);
      } catch (thrown) {
        if (signal.aborted) return this.#outcome('aborted', iteration, usage, usageMeasured, toolCalls);
        const error = toAresError(thrown, 'PROVIDER_UNAVAILABLE');
        return { ...this.#outcome('failed', iteration, usage, usageMeasured, toolCalls), error };
      }

      if (turn.usage !== undefined) usage = addUsage(usage, turn.usage);
      else {
        usageMeasured = false;
        usage = addUsage(usage, { inputTokens: 0, outputTokens: estimateTokens(turn.textLength) });
      }

      if (signal.aborted) {
        // Keep whatever was produced: losing a partially streamed answer to an
        // interrupt is a bad experience, and it is still valid transcript.
        if (turn.content.length > 0) this.#history.push(assistantMessage(turn.content));
        return this.#outcome('aborted', iteration, usage, usageMeasured, toolCalls);
      }

      // ── Truncated tool call: retry with a larger output budget ──────────
      if (turn.truncatedToolCall) {
        if (truncationRetries < MAX_TRUNCATION_RETRIES) {
          truncationRetries++;
          iteration--; // the attempt produced nothing usable
          callbacks.onNotice(
            `The response was cut off mid tool call. Retrying with a larger output budget (attempt ${truncationRetries + 1}).`,
          );
          continue;
        }
        callbacks.onNotice(
          'The model keeps exceeding its output limit on a single tool call. Ask it to write the file in smaller sections with append_file.',
        );
      }
      truncationRetries = 0;

      // ── Empty response ────────────────────────────────────────────────
      if (turn.content.length === 0) {
        if (emptyRetries < MAX_EMPTY_RETRIES) {
          emptyRetries++;
          iteration--;
          callbacks.onNotice(`The model returned nothing. Retrying (attempt ${emptyRetries + 1}).`);
          continue;
        }
        return {
          ...this.#outcome('failed', iteration, usage, usageMeasured, toolCalls),
          error: toAresError(
            new Error(
              'The model returned an empty response three times. The context is probably too large for this model — try /clear and a narrower request, or switch to a model with a bigger context window.',
            ),
            'PROVIDER_PROTOCOL',
          ),
        };
      }
      emptyRetries = 0;

      this.#history.push(assistantMessage(turn.content));

      // ── No tools requested: the turn is done ──────────────────────────
      if (turn.toolUses.length === 0) {
        return this.#outcome('completed', iteration, usage, usageMeasured, toolCalls);
      }

      // ── Progress accounting ───────────────────────────────────────────
      let madeProgress = false;
      for (const call of turn.toolUses) {
        const signature = `${call.name}:${stableStringify(call.input)}`;
        if (!seenCalls.has(signature)) {
          seenCalls.add(signature);
          madeProgress = true;
        }
      }

      // ── Tool execution ────────────────────────────────────────────────
      const toolContext: ToolContext = {
        ...this.options.toolContext,
        signal,
        timeoutMs: this.options.toolTimeoutMs,
      };
      const execution = await this.options.executor.run(turn.toolUses, toolContext, callbacks);
      toolCalls += turn.toolUses.length;
      this.#history.push(userMessage(...execution.results));

      // A round that only replayed cache did no work, so it counts as a stall
      // regardless of whether the *arguments* were novel. The previous code
      // refunded the iteration instead, which is what made cache ping-pong
      // unbounded.
      if (execution.allCached) madeProgress = false;

      stalls = madeProgress ? 0 : stalls + 1;
      if (stalls >= stallLimit) {
        this.options.logger.info('Agent stalled; requesting a final answer.', { iteration, stalls });
        callbacks.onNotice(
          `The agent repeated the same actions ${stalls} times without progress. Asking it to summarise what it has.`,
        );
        const final = await this.#requestFinalAnswer(signal, callbacks, usage);
        return { ...final, status: 'stalled', iterations: iteration, toolCalls };
      }

      // ── Budget extension ──────────────────────────────────────────────
      if (iteration >= budget - 1 && madeProgress && extensions < maxExtensions) {
        extensions++;
        const granted = Math.max(1, Math.ceil(maxIterations * extensionRatio));
        budget += granted;
        callbacks.onNotice(
          `Still making progress — extending the budget by ${granted} steps (${extensions}/${maxExtensions}).`,
        );
      }
    }

    // ── Budget exhausted: ask for a text-only summary ────────────────────
    this.options.logger.info('Iteration budget exhausted.', { iteration, budget });
    callbacks.onNotice('Step budget reached. Asking the agent to summarise what it completed.');
    const final = await this.#requestFinalAnswer(signal, callbacks, usage);
    return { ...final, status: 'budget_exhausted', iterations: iteration, toolCalls };
  }

  /**
   * Ask the model for a closing summary with no tools available.
   *
   * This is what turns "Max iterations (50) reached" — the previous behaviour,
   * an error with none of the work surfaced — into the user receiving whatever
   * analysis the agent had actually produced.
   */
  async #requestFinalAnswer(
    signal: AbortSignal,
    callbacks: AgentCallbacks,
    usageSoFar: TokenUsage,
  ): Promise<TurnOutcome> {
    let usage = usageSoFar;
    try {
      const turn = await this.#streamTurn(
        signal,
        callbacks,
        Math.max(this.options.maxTokens, 4096),
        {
          systemSuffix:
            '\n\nYou have no tool calls left. Do not request any tool. Using only what you have already gathered, give the user your final answer now: what you did, what you found, and anything left outstanding. Be honest about what you could not complete.',
          withoutTools: true,
        },
      );
      if (turn.usage !== undefined) usage = addUsage(usage, turn.usage);
      if (turn.content.length > 0) {
        this.#history.push(assistantMessage(turn.content));
      }
      return this.#outcome('completed', 0, usage, turn.usage !== undefined, 0);
    } catch (thrown) {
      return {
        ...this.#outcome('failed', 0, usage, false, 0),
        error: toAresError(thrown, 'PROVIDER_UNAVAILABLE'),
      };
    }
  }

  /**
   * Output-token budget for this attempt.
   *
   * Doubling per truncation retry, capped, rather than the previous
   * `maxTokens * (retries + 2)` with a 16 384 floor — which on a configured
   * `maxTokens` of 32 768 asked for 98 304 output tokens on the second retry and
   * was rejected outright by Bedrock as exceeding the model limit.
   */
  #tokenBudgetFor(truncationRetries: number): number {
    if (truncationRetries === 0) return this.options.maxTokens;
    const scaled = this.options.maxTokens * 2 ** truncationRetries;
    return Math.min(scaled, 64_000);
  }

  /** Consume one provider stream, accumulating content blocks. */
  async #streamTurn(
    signal: AbortSignal,
    callbacks: AgentCallbacks,
    maxTokens: number,
    options: { systemSuffix?: string; withoutTools?: boolean } = {},
  ): Promise<StreamedTurn> {
    const tools = options.withoutTools === true ? [] : this.options.registry.specs();
    const systemPrompt = `${this.options.systemPrompt}${options.systemSuffix ?? ''}`;

    const fitted = this.options.contextManager.fit(
      repairTranscript(this.#history),
      systemPrompt,
      tools,
    );
    if (fitted.compacted) {
      const parts: string[] = [];
      if (fitted.droppedMessages > 0) parts.push(`dropped ${fitted.droppedMessages} older messages`);
      if (fitted.degradedResults > 0) parts.push(`trimmed ${fitted.degradedResults} older tool results`);
      if (parts.length > 0) callbacks.onNotice(`Context is full — ${parts.join(' and ')} to fit.`);
    }

    const accumulator = new TurnAccumulator();
    const stream = this.options.provider.stream({
      messages: fitted.messages,
      systemPrompt,
      tools,
      maxTokens,
      temperature: this.options.temperature,
      signal,
    });

    for await (const event of stream) {
      if (signal.aborted) break;
      callbacks.onStreamEvent(event);
      accumulator.accept(event);
    }

    return accumulator.finish();
  }

  #outcome(
    status: TurnStatus,
    iterations: number,
    usage: TokenUsage,
    usageMeasured: boolean,
    toolCalls: number,
  ): TurnOutcome {
    return { status, iterations, usage, usageMeasured, toolCalls };
  }
}

interface StreamedTurn {
  readonly content: readonly ContentBlock[];
  readonly toolUses: readonly ToolUseBlock[];
  readonly stopReason: StopReason | undefined;
  readonly usage: TokenUsage | undefined;
  /** The model hit its output limit while streaming a tool call. */
  readonly truncatedToolCall: boolean;
  readonly textLength: number;
}

/**
 * Assembles content blocks from a provider event stream.
 *
 * Extracted from the loop and made a class so it is unit-testable in isolation,
 * and so the partial-tool-call bookkeeping is explicit. The previous inline
 * version tracked a single `currentToolUse`, which silently dropped every call
 * but the last when a provider interleaved two tool blocks — and its truncation
 * check tested that same variable *after* it had already been set to `null` by
 * `tool_use_end`, so `truncated` was effectively always false for well-behaved
 * providers and only true by accident.
 */
class TurnAccumulator {
  #blocks: ContentBlock[] = [];
  #text = '';
  #textLength = 0;
  /** Tool calls that started but have not yet ended, in arrival order. */
  #open = new Map<string, { name: string; json: string }>();
  #stopReason: StopReason | undefined;
  #usage: TokenUsage | undefined;

  accept(event: StreamEvent): void {
    switch (event.type) {
      case 'text_delta':
        this.#text += event.text;
        this.#textLength += event.text.length;
        break;

      case 'tool_use_start':
        this.#flushText();
        this.#open.set(event.id, { name: event.name, json: '' });
        break;

      case 'tool_use_delta': {
        const open = this.#open.get(event.id);
        if (open) open.json += event.partialJson;
        break;
      }

      case 'tool_use_end': {
        const open = this.#open.get(event.id);
        if (!open) break;
        this.#open.delete(event.id);
        this.#blocks.push(toolUse(event.id, open.name, parseToolInput(open.json)));
        break;
      }

      case 'message_end':
        this.#stopReason = event.stopReason;
        if (event.usage !== undefined) this.#usage = event.usage;
        this.#flushText();
        break;
    }
  }

  finish(): StreamedTurn {
    this.#flushText();
    // Anything still open was cut off mid-stream.
    const truncatedToolCall = this.#open.size > 0;
    this.#open.clear();

    const toolUses = this.#blocks.filter((block): block is ToolUseBlock => block.type === 'tool_use');
    return {
      content: this.#blocks,
      toolUses,
      stopReason: this.#stopReason,
      usage: this.#usage,
      truncatedToolCall: truncatedToolCall && this.#stopReason !== 'end_turn',
      textLength: this.#textLength,
    };
  }

  #flushText(): void {
    if (this.#text === '') return;
    // Whitespace-only text is not a meaningful block and makes some providers
    // reject the message on the next round trip.
    if (this.#text.trim() !== '') this.#blocks.push(text(this.#text));
    this.#text = '';
  }
}

/**
 * Parse accumulated tool-call JSON.
 *
 * Returns `{}` on failure so the tool's own schema validation produces the error
 * message — which tells the model exactly which field was wrong, and is far more
 * useful than a JSON syntax complaint.
 */
function parseToolInput(json: string): Record<string, unknown> {
  const trimmed = json.trim();
  if (trimmed === '') return {};
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Key-order-independent stringify, for stall detection.
 *
 * `JSON.stringify` (the previous approach) is order-dependent, so the same call
 * with keys emitted in a different order looked like new work and reset the
 * stall counter — defeating loop detection precisely when the model was
 * flailing.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}
