import type { TokenUsage } from './usage.js';

/**
 * Provider stream events.
 *
 * Discriminated on `type` with per-variant payloads, rather than the previous
 * single interface where every field was optional (`text?`, `toolUse?`,
 * `stopReason?`). That shape meant every consumer wrote `event.text ?? ''` and
 * `event.toolUse?.id ?? ''`, and a provider that forgot to set a field failed
 * silently instead of at the type level.
 */

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence';

export interface TextDeltaEvent {
  readonly type: 'text_delta';
  readonly text: string;
}

export interface ToolUseStartEvent {
  readonly type: 'tool_use_start';
  readonly id: string;
  readonly name: string;
}

/** A chunk of the tool call's JSON arguments. Concatenate in arrival order. */
export interface ToolUseDeltaEvent {
  readonly type: 'tool_use_delta';
  readonly id: string;
  readonly partialJson: string;
}

export interface ToolUseEndEvent {
  readonly type: 'tool_use_end';
  readonly id: string;
}

export interface MessageEndEvent {
  readonly type: 'message_end';
  readonly stopReason: StopReason;
  readonly usage?: TokenUsage;
}

export type StreamEvent =
  | TextDeltaEvent
  | ToolUseStartEvent
  | ToolUseDeltaEvent
  | ToolUseEndEvent
  | MessageEndEvent;

export const textDelta = (text: string): TextDeltaEvent => ({ type: 'text_delta', text });
export const toolUseStart = (id: string, name: string): ToolUseStartEvent => ({
  type: 'tool_use_start',
  id,
  name,
});
export const toolUseDelta = (id: string, partialJson: string): ToolUseDeltaEvent => ({
  type: 'tool_use_delta',
  id,
  partialJson,
});
export const toolUseEnd = (id: string): ToolUseEndEvent => ({ type: 'tool_use_end', id });
export const messageEnd = (stopReason: StopReason, usage?: TokenUsage): MessageEndEvent => ({
  type: 'message_end',
  stopReason,
  ...(usage !== undefined ? { usage } : {}),
});
