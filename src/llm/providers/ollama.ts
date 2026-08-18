import { randomUUID } from 'node:crypto';
import { isText, isToolResult, isToolUse } from '../../domain/message.js';
import {
  messageEnd,
  textDelta,
  toolUseDelta,
  toolUseEnd,
  toolUseStart,
  type StopReason,
  type StreamEvent,
} from '../../domain/stream.js';
import type { ToolSpec } from '../../domain/tool.js';
import { providerError } from '../../kernel/errors.js';
import type { Logger } from '../../kernel/logger.js';
import { httpRequest, readLines } from '../http.js';
import type { ChatRequest, LLMProvider, ProviderHealth } from '../provider.js';

/**
 * Ollama provider — serves both local Ollama and hosted Ollama Cloud.
 *
 * The previous codebase had two near-identical 240/280-line classes for these,
 * differing only by an `Authorization` header, a default `num_ctx`, and the
 * presence of retry logic. Every protocol fix had to be applied twice, and in
 * practice wasn't: the local provider's `stopReason` was computed from a
 * variable that had just been reset to `null`, so it *always* reported
 * `end_turn` — meaning the agent loop could never see `tool_use` or, critically,
 * `max_tokens`, disabling its truncation-retry path entirely for local Ollama.
 */

export interface OllamaProviderOptions {
  readonly id: 'ollama' | 'ollama-cloud';
  readonly baseUrl: string;
  readonly model: string;
  readonly numCtx: number;
  readonly apiKey?: string;
  readonly requestTimeoutMs: number;
  readonly streamIdleTimeoutMs: number;
  readonly retryAttempts: number;
  readonly logger: Logger;
}

interface OllamaWireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  /** Links a tool result back to the call that produced it. */
  tool_name?: string;
}

interface OllamaChunk {
  message?: {
    content?: string;
    tool_calls?: { function?: { name?: string; arguments?: unknown } }[];
  };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

export class OllamaProvider implements LLMProvider {
  readonly id: string;
  readonly model: string;
  readonly contextWindow: number;
  readonly reportsUsage = true;

  #label: string;

  constructor(private readonly options: OllamaProviderOptions) {
    this.id = options.id;
    this.model = options.model;
    this.contextWindow = options.numCtx;
    this.#label = options.id === 'ollama' ? 'Ollama' : 'Ollama Cloud';

    if (options.id === 'ollama-cloud' && (options.apiKey ?? '') === '') {
      throw providerError('Ollama Cloud requires an API key.', 'PROVIDER_AUTH', {
        hint: 'Set one with `ares config set ollamaCloud.apiKey <KEY>` (create it at ollama.com).',
      });
    }
  }

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, undefined> {
    const response = await httpRequest({
      url: `${this.options.baseUrl}/api/chat`,
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify(this.#buildBody(request, true)),
      signal: request.signal,
      timeoutMs: this.options.requestTimeoutMs,
      attempts: this.options.retryAttempts,
      label: this.#label,
      onRetry: (error, attempt, delayMs) =>
        this.options.logger.warn('Retrying Ollama request.', {
          attempt,
          delayMs,
          reason: error.message,
        }),
    });

    let sawToolCall = false;
    let emittedText = false;
    let ended = false;
    /** Accumulated text content — checked at end for tool calls in content. */
    let accumulatedContent = '';

    for await (const line of readLines(response, {
      signal: request.signal,
      idleTimeoutMs: this.options.streamIdleTimeoutMs,
    })) {
      if (line.trim() === '') continue;

      let chunk: OllamaChunk;
      try {
        chunk = JSON.parse(line) as OllamaChunk;
      } catch {
        // A malformed line mid-stream is a protocol violation, but discarding it
        // and continuing salvages the rest of the turn.
        this.options.logger.debug('Discarding unparseable Ollama stream line.', {
          preview: line.slice(0, 120),
        });
        continue;
      }

      if (chunk.error !== undefined && chunk.error !== '') {
        const notFound = chunk.error.includes('not found');
        throw providerError(`${this.#label} error: ${chunk.error}`, 'PROVIDER_PROTOCOL', {
          hint: notFound ? `Pull the model first: \`ollama pull ${this.model}\`.` : undefined,
        });
      }

      const toolCalls = chunk.message?.tool_calls ?? [];
      for (const call of toolCalls) {
        const name = call.function?.name;
        if (name === undefined || name === '') continue;
        sawToolCall = true;

        const id = `call_${randomUUID()}`;
        const argumentsJson = safeStringify(call.function?.arguments ?? {});
        yield toolUseStart(id, name);
        yield toolUseDelta(id, argumentsJson);
        yield toolUseEnd(id);
      }

      const content = chunk.message?.content;
      if (content !== undefined && content !== '') {
        accumulatedContent += content;
        // Don't emit text yet if we haven't seen the final chunk — we may need
        // to reinterpret it as a tool call.
        if (!sawToolCall) {
          emittedText = true;
          yield textDelta(content);
        }
      }

      if (chunk.done === true) {
        ended = true;

        // Fallback: some models (Qwen2.5) put tool calls in content as JSON
        // instead of using the tool_calls field. Detect and convert.
        if (!sawToolCall && accumulatedContent.trim() !== '') {
          const extracted = extractAllToolCallsFromContent(accumulatedContent);
          if (extracted.length > 0) {
            sawToolCall = true;
            for (const call of extracted) {
              const id = `call_${randomUUID()}`;
              yield toolUseStart(id, call.name);
              yield toolUseDelta(id, safeStringify(call.arguments));
              yield toolUseEnd(id);
            }
          }
        }

        yield messageEnd(this.#stopReason(chunk, sawToolCall), {
          inputTokens: chunk.prompt_eval_count ?? 0,
          outputTokens: chunk.eval_count ?? 0,
        });
      }
    }

    // A stream that closes without `done: true` means the connection dropped.
    // Emitting a terminal event keeps the agent loop's state machine consistent
    // instead of leaving it waiting for an event that will never arrive.
    if (!ended) {
      this.options.logger.warn('Ollama stream ended without a completion marker.', {
        emittedText,
        sawToolCall,
      });
      yield messageEnd(sawToolCall ? 'tool_use' : 'end_turn');
    }
  }

  async healthCheck(signal: AbortSignal): Promise<ProviderHealth> {
    try {
      const response = await httpRequest({
        url: `${this.options.baseUrl}/api/tags`,
        headers: this.#headers(),
        signal,
        timeoutMs: Math.min(this.options.requestTimeoutMs, 10_000),
        attempts: 1,
        label: this.#label,
      });
      const body = (await response.json()) as { models?: { name?: string }[] };
      const models = (body.models ?? [])
        .map((entry) => entry.name)
        .filter((name): name is string => typeof name === 'string');

      if (models.length > 0 && !models.some((name) => matchesModel(name, this.model))) {
        return {
          ok: false,
          detail: `Reachable, but model "${this.model}" is not available.`,
          models,
        };
      }
      return { ok: true, detail: `Reachable at ${this.options.baseUrl}.`, models };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  #headers(): Record<string, string> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.options.apiKey !== undefined && this.options.apiKey !== '') {
      headers['authorization'] = `Bearer ${this.options.apiKey}`;
    }
    return headers;
  }

  #buildBody(request: ChatRequest, stream: boolean): Record<string, unknown> {
    const tools = request.tools.map(toOllamaTool);
    return {
      model: this.model,
      messages: toWireMessages(request),
      stream,
      options: {
        num_predict: request.maxTokens,
        temperature: request.temperature,
        num_ctx: this.options.numCtx,
      },
      ...(tools.length > 0 ? { tools } : {}),
    };
  }

  /**
   * Map Ollama's completion signal to a stop reason.
   *
   * `done_reason: 'length'` is how Ollama reports hitting `num_predict`.
   * Surfacing it as `max_tokens` is what lets the agent loop retry a truncated
   * tool call with a larger budget — the previous implementation never emitted
   * `max_tokens`, so a large `write_file` that got cut off was silently dropped
   * and the turn appeared to succeed with nothing written.
   */
  #stopReason(chunk: OllamaChunk, sawToolCall: boolean): StopReason {
    if (chunk.done_reason === 'length') return 'max_tokens';
    if (chunk.done_reason === 'stop' && sawToolCall) return 'tool_use';
    if (sawToolCall) return 'tool_use';
    return 'end_turn';
  }
}

function toOllamaTool(spec: ToolSpec): Record<string, unknown> {
  return {
    type: 'function',
    function: { name: spec.name, description: spec.description, parameters: spec.inputSchema },
  };
}

/**
 * Convert the transcript to Ollama's wire format.
 *
 * Ollama expects tool results as separate `role: 'tool'` messages placed after
 * the assistant message containing the call, keyed by `tool_name`. Since ARES
 * stores results as `tool_result` blocks inside a user message, they are split
 * out here.
 *
 * Note the ordering fix: the previous implementation emitted the parent message
 * and *then* the tool results, but computed `toolNameById` while walking the
 * same list — so a result whose call appeared in an earlier message worked,
 * while the map lookup for a `tool_result` in the *same* message as its
 * `tool_use` depended on block iteration order. Using the block's own
 * `toolName` removes the map and the ordering hazard entirely.
 */
function toWireMessages(request: ChatRequest): OllamaWireMessage[] {
  const output: OllamaWireMessage[] = [];
  if (request.systemPrompt !== '') {
    output.push({ role: 'system', content: request.systemPrompt });
  }

  for (const message of request.messages) {
    const results: OllamaWireMessage[] = [];
    let text = '';
    const toolCalls: NonNullable<OllamaWireMessage['tool_calls']> = [];

    for (const block of message.content) {
      if (isText(block)) {
        text += block.text;
      } else if (isToolUse(block)) {
        toolCalls.push({ function: { name: block.name, arguments: block.input as Record<string, unknown> } });
      } else if (isToolResult(block)) {
        results.push({
          role: 'tool',
          content: block.isError ? `ERROR: ${block.content}` : block.content,
          tool_name: block.toolName,
        });
      }
    }

    if (toolCalls.length > 0) {
      output.push({ role: message.role, content: text, tool_calls: toolCalls });
    } else if (text !== '') {
      output.push({ role: message.role, content: text });
    }
    output.push(...results);
  }

  return output;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '{}';
  } catch {
    return '{}';
  }
}

/** `llama3.1` should match the served `llama3.1:latest`. */
function matchesModel(available: string, wanted: string): boolean {
  if (available === wanted) return true;
  const strip = (name: string): string => name.replace(/:latest$/, '');
  return strip(available) === strip(wanted);
}

/**
 * Detect tool calls that the model put in `content` as JSON instead of using
 * the `tool_calls` field. Common with Qwen2.5 models on Ollama.
 *
 * Handles:
 *   - Entire content is a single JSON tool call
 *   - Tool call JSON embedded within prose text
 *   - Multiple tool calls embedded in text
 *
 * Accepted JSON shapes:
 *   {"name": "write_file", "arguments": {"path": "...", "content": "..."}}
 *   {"name": "write_file", "parameters": {"path": "...", "content": "..."}}
 *   [{"name": "...", "arguments": {...}}]
 */
/** Extract ALL tool calls embedded in content text. */
function extractAllToolCallsFromContent(
  content: string,
): { name: string; arguments: Record<string, unknown> }[] {
  const trimmed = content.trim();
  if (trimmed === '') return [];

  const candidates = findJsonObjects(trimmed);
  const results: { name: string; arguments: Record<string, unknown> }[] = [];
  for (const candidate of candidates) {
    const result = parseAsToolCall(candidate);
    if (result !== undefined) results.push(result);
  }
  return results;
}

/** Extract potential JSON objects/arrays from a string by brace matching. */
function findJsonObjects(text: string): string[] {
  const results: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '{' || text[i] === '[') {
      const end = findMatchingBrace(text, i);
      if (end !== -1) {
        results.push(text.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    i++;
  }
  return results;
}

/** Find the matching closing brace/bracket, respecting nesting and strings. */
function findMatchingBrace(text: string, start: number): number {
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && inString) { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Try to parse a JSON string as a tool call. */
function parseAsToolCall(
  json: string,
): { name: string; arguments: Record<string, unknown> } | undefined {
  try {
    let parsed: unknown = JSON.parse(json);

    // Unwrap array — take the first element
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) return undefined;
      parsed = parsed[0];
    }

    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const obj = parsed as Record<string, unknown>;

    // Must have a "name" field that looks like a tool name
    const name = obj['name'];
    if (typeof name !== 'string' || name === '' || name.length > 64) return undefined;
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)) return undefined;

    // Arguments can be in "arguments" or "parameters"
    const args = obj['arguments'] ?? obj['parameters'] ?? {};
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined;

    return { name, arguments: args as Record<string, unknown> };
  } catch {
    return undefined;
  }
}
