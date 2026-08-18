import type { Message } from '../domain/message.js';
import type { StreamEvent } from '../domain/stream.js';
import type { ToolSpec } from '../domain/tool.js';

/**
 * LLM provider contract.
 *
 * Narrowed from the previous interface, which required both `chat()` and
 * `stream()`. Every call site used `stream()`; `chat()` existed only so
 * `healthCheck` could reuse it, and each provider carried a duplicate
 * request-building and response-parsing path for it — including subtly
 * different tool-call id generation between the two. One path now.
 */
export interface ChatRequest {
  readonly messages: readonly Message[];
  readonly systemPrompt: string;
  readonly tools: readonly ToolSpec[];
  readonly maxTokens: number;
  readonly temperature: number;
  readonly signal: AbortSignal;
}

export interface ProviderHealth {
  readonly ok: boolean;
  readonly detail: string;
  /** Models the endpoint reports, when it can enumerate them. */
  readonly models?: readonly string[];
}

export interface LLMProvider {
  /** Stable provider id, matching the config enum. */
  readonly id: string;
  /** Model this instance is bound to, for display and cost lookup. */
  readonly model: string;
  /** Context window in tokens, for budgeting. */
  readonly contextWindow: number;
  /** True when the provider reports real token counts. */
  readonly reportsUsage: boolean;

  stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, undefined>;
  healthCheck(signal: AbortSignal): Promise<ProviderHealth>;
}
