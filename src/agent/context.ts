import {
  isText,
  isToolResult,
  isToolUse,
  messageSize,
  type ContentBlock,
  type Message,
} from '../domain/message.js';
import type { ToolSpec } from '../domain/tool.js';
import { estimateTokens } from '../domain/usage.js';
import type { Logger } from '../kernel/logger.js';

/**
 * Context window management.
 *
 * The previous `fitContext()` had three structural problems:
 *
 * 1. **A single hardcoded 160 000-character budget** regardless of model. On
 *    Ollama with the default `num_ctx` of 4096 (~15 000 chars) it never
 *    triggered, so prompts were silently truncated by the *server* — which is
 *    the actual root cause of the "model returned an empty response" bug the
 *    code worked around with token-boosted retries.
 *
 * 2. **It only ever shortened block contents, never dropped messages.** Once a
 *    conversation was long enough that even 500 chars per old message exceeded
 *    the budget, it stayed over budget forever and every subsequent call failed
 *    the same way.
 *
 * 3. **The system prompt and tool schemas were not counted.** With ~19 tools
 *    those are several thousand tokens of fixed overhead, so the budget was
 *    systematically optimistic.
 *
 * The replacement is a two-stage compactor: degrade oldest tool results first
 * (they dominate the transcript and are re-fetchable), then evict whole
 * exchanges. Both stages preserve `tool_use`/`tool_result` pairing, because
 * breaking it makes the next provider call invalid.
 */

export interface ContextBudget {
  /** Total model context window in tokens. */
  readonly contextWindow: number;
  /** Fraction of the window the transcript may occupy. */
  readonly ratio: number;
  /** Tokens reserved for the model's own response. */
  readonly reservedForOutput: number;
}

export interface FitResult {
  readonly messages: readonly Message[];
  readonly estimatedTokens: number;
  readonly budgetTokens: number;
  /** True when anything was shortened or dropped. */
  readonly compacted: boolean;
  readonly droppedMessages: number;
  readonly degradedResults: number;
}

/** Recent exchanges kept at full fidelity. */
const RECENT_MESSAGES = 8;
/** Characters retained from a degraded tool result. */
const DEGRADED_RESULT_CHARS = 400;

export class ContextManager {
  constructor(
    private readonly budget: ContextBudget,
    private readonly logger: Logger,
  ) {}

  /** Fixed overhead of the system prompt plus tool declarations, in tokens. */
  overheadTokens(systemPrompt: string, tools: readonly ToolSpec[]): number {
    let characters = systemPrompt.length;
    for (const tool of tools) {
      characters += tool.name.length + tool.description.length;
      characters += JSON.stringify(tool.inputSchema).length;
      // Per-tool wire framing the provider adds on top of the declaration.
      characters += 40;
    }
    return estimateTokens(characters);
  }

  estimateTranscriptTokens(messages: readonly Message[]): number {
    let characters = 0;
    for (const message of messages) {
      // ~8 characters of per-message framing (role, delimiters).
      characters += messageSize(message) + 8;
    }
    return estimateTokens(characters);
  }

  /**
   * Shrink the transcript to fit the available budget.
   *
   * The first message is always preserved: it is the user's task, and losing it
   * makes the model drift. The last `RECENT_MESSAGES` are preserved intact
   * because that is the working state of the current turn.
   */
  fit(messages: readonly Message[], systemPrompt: string, tools: readonly ToolSpec[]): FitResult {
    const overhead = this.overheadTokens(systemPrompt, tools);
    const available = Math.max(
      1024,
      Math.floor(this.budget.contextWindow * this.budget.ratio) -
        overhead -
        this.budget.reservedForOutput,
    );

    let current = this.estimateTranscriptTokens(messages);
    if (current <= available) {
      return {
        messages,
        estimatedTokens: current,
        budgetTokens: available,
        compacted: false,
        droppedMessages: 0,
        degradedResults: 0,
      };
    }

    // ── Stage 1: degrade old tool results ─────────────────────────────────
    let working = [...messages];
    let degraded = 0;
    const protectedFrom = Math.max(1, working.length - RECENT_MESSAGES);

    for (let index = 1; index < protectedFrom && current > available; index++) {
      const message = working[index];
      if (!message) continue;
      const { content, changed } = degradeContent(message.content);
      if (!changed) continue;
      working[index] = { role: message.role, content };
      degraded++;
      current = this.estimateTranscriptTokens(working);
    }

    // ── Stage 2: evict whole exchanges from the front ─────────────────────
    let dropped = 0;
    while (current > available && working.length > RECENT_MESSAGES + 1) {
      // Evict from index 1 (keeping the task at 0). An assistant message with
      // tool calls is evicted together with the user message carrying its
      // results, so pairing is never broken.
      const evictCount = evictionSize(working, 1);
      if (evictCount === 0) break;
      working.splice(1, evictCount);
      dropped += evictCount;
      current = this.estimateTranscriptTokens(working);
    }

    // ── Stage 3: last resort — truncate the recent window too ─────────────
    if (current > available) {
      working = working.map((message, index) => {
        if (index === 0) return message;
        const { content } = degradeContent(message.content, 1200);
        return { role: message.role, content };
      });
      current = this.estimateTranscriptTokens(working);
    }

    if (current > available) {
      // Honest reporting rather than pretending it fits. The loop surfaces this
      // to the user as "the task is too large for this model's context window",
      // which is actionable, instead of the model returning an empty response.
      this.logger.warn('Transcript still exceeds the context budget after compaction.', {
        estimatedTokens: current,
        budgetTokens: available,
      });
    }

    this.logger.debug('Compacted transcript.', {
      from: messages.length,
      to: working.length,
      dropped,
      degraded,
      estimatedTokens: current,
      budgetTokens: available,
    });

    return {
      messages: working,
      estimatedTokens: current,
      budgetTokens: available,
      compacted: true,
      droppedMessages: dropped,
      degradedResults: degraded,
    };
  }

  /**
   * Fraction of the budget currently used, for the UI indicator.
   *
   * Reported against the *usable* budget rather than the raw window, so "90%"
   * genuinely means "close to compaction" — the previous UI compared the last
   * prompt against a hardcoded 200 000 regardless of the active model, so on
   * Ollama it always showed a near-empty bar.
   */
  utilisation(promptTokens: number, systemPrompt: string, tools: readonly ToolSpec[]): number {
    const overhead = this.overheadTokens(systemPrompt, tools);
    const available = Math.max(
      1,
      Math.floor(this.budget.contextWindow * this.budget.ratio) - overhead - this.budget.reservedForOutput,
    );
    return Math.min(1, promptTokens / available);
  }
}

/**
 * Number of messages that must be evicted together starting at `index`.
 *
 * An assistant message containing `tool_use` blocks cannot be evicted without
 * also evicting the message holding the matching `tool_result` blocks, or the
 * transcript becomes invalid for strict providers.
 */
function evictionSize(messages: readonly Message[], index: number): number {
  const first = messages[index];
  if (!first) return 0;

  const pending = new Set(first.content.filter(isToolUse).map((block) => block.id));
  if (pending.size === 0) return 1;

  let count = 1;
  for (let cursor = index + 1; cursor < messages.length && pending.size > 0; cursor++) {
    const message = messages[cursor];
    if (!message) break;
    for (const block of message.content) {
      if (isToolResult(block)) pending.delete(block.toolUseId);
    }
    count++;
  }
  return count;
}

/** Shorten text and tool-result blocks, leaving tool_use inputs intact. */
function degradeContent(
  content: readonly ContentBlock[],
  limit = DEGRADED_RESULT_CHARS,
): { content: ContentBlock[]; changed: boolean } {
  let changed = false;
  const output = content.map((block): ContentBlock => {
    if (isToolResult(block) && block.content.length > limit) {
      changed = true;
      return {
        ...block,
        content: `${block.content.slice(0, limit)}\n… [older tool output trimmed to fit the context window — call the tool again if you need the full result]`,
      };
    }
    if (isText(block) && block.text.length > limit * 3) {
      changed = true;
      return {
        ...block,
        text: `${block.text.slice(0, limit * 3)}\n… [trimmed to fit the context window]`,
      };
    }
    // `tool_use` inputs are never trimmed: a truncated input is invalid JSON and
    // providers reject the whole message.
    return block;
  });
  return { content: output, changed };
}
