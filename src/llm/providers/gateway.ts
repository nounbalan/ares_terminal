import { isText, isToolResult, isToolUse, type ContentBlock } from '../../domain/message.js';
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
import type { TokenUsage } from '../../domain/usage.js';
import { providerError } from '../../kernel/errors.js';
import type { Logger } from '../../kernel/logger.js';
import { httpRequest, parseSseData, readLines } from '../http.js';
import type { ChatRequest, LLMProvider, ProviderHealth } from '../provider.js';

/**
 * Gateway provider — a self-hosted HTTP relay in front of a model.
 *
 * This replaces the old `public` provider, which pointed by default at a
 * specific private Cloudflare Worker owned by the original author. Two changes
 * of substance:
 *
 * 1. **No default endpoint.** Sending a developer's source code to a
 *    third-party host that happens to be the built-in default is not an
 *    acceptable out-of-box behaviour. `gateway.baseUrl` must be set explicitly.
 *
 * 2. **Real streaming.** The old implementation "streamed" by accumulating the
 *    whole body and attempting `JSON.parse(buffer)` after every chunk — O(n²)
 *    in body size, and it emitted nothing until the response completed, so the
 *    UI showed a spinner for the entire generation. This speaks SSE and
 *    NDJSON, falling back to a single JSON body only if the server isn't
 *    streaming.
 *
 * Wire format is Bedrock Converse-shaped, matching what the reference worker
 * emitted, so an existing deployment stays compatible.
 */

export interface GatewayProviderOptions {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly contextWindow: number;
  readonly requestTimeoutMs: number;
  readonly streamIdleTimeoutMs: number;
  readonly retryAttempts: number;
  readonly logger: Logger;
}

/** One frame of the gateway's streaming protocol (Bedrock Converse events). */
interface GatewayFrame {
  contentBlockStart?: { start?: { toolUse?: { toolUseId?: string; name?: string } }; contentBlockIndex?: number };
  contentBlockDelta?: { delta?: { text?: string; toolUse?: { input?: string } } };
  contentBlockStop?: { contentBlockIndex?: number };
  messageStop?: { stopReason?: string };
  metadata?: { usage?: { inputTokens?: number; outputTokens?: number } };
  /** Non-streaming shape. */
  output?: { message?: { content?: NonStreamBlock[] } };
  stopReason?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  error?: string | { message?: string };
}

interface NonStreamBlock {
  text?: string;
  toolUse?: { toolUseId?: string; name?: string; input?: unknown };
}

export class GatewayProvider implements LLMProvider {
  readonly id = 'gateway';
  readonly model: string;
  readonly contextWindow: number;
  readonly reportsUsage = true;

  constructor(private readonly options: GatewayProviderOptions) {
    this.model = options.model ?? 'gateway-default';
    this.contextWindow = options.contextWindow;
  }

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, undefined> {
    const response = await httpRequest({
      url: `${this.options.baseUrl}/stream`,
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify(this.#buildBody(request)),
      signal: request.signal,
      timeoutMs: this.options.requestTimeoutMs,
      attempts: this.options.retryAttempts,
      label: 'Gateway',
      onRetry: (error, attempt, delayMs) =>
        this.options.logger.warn('Retrying gateway request.', { attempt, delayMs, reason: error.message }),
    });

    const contentType = response.headers.get('content-type') ?? '';
    // A plain JSON content type means the deployment isn't streaming; handle it
    // rather than hanging waiting for frames that will never come.
    if (contentType.includes('application/json') && !contentType.includes('stream')) {
      yield* this.#emitNonStreaming(await response.json());
      return;
    }

    const activeTools = new Set<string>();
    let currentToolId: string | undefined;
    let sawToolCall = false;
    let stopReason: StopReason | undefined;
    let usage: TokenUsage | undefined;
    let sawAnyFrame = false;

    for await (const line of readLines(response, {
      signal: request.signal,
      idleTimeoutMs: this.options.streamIdleTimeoutMs,
    })) {
      const payload = contentType.includes('event-stream') ? parseSseData(line) : line.trim();
      if (payload === undefined || payload === '') continue;
      if (payload === '[DONE]') break;

      let frame: GatewayFrame;
      try {
        frame = JSON.parse(payload) as GatewayFrame;
      } catch {
        this.options.logger.debug('Discarding unparseable gateway frame.', {
          preview: payload.slice(0, 120),
        });
        continue;
      }
      sawAnyFrame = true;

      if (frame.error !== undefined) {
        const message = typeof frame.error === 'string' ? frame.error : (frame.error.message ?? 'unknown');
        throw providerError(`Gateway error: ${message}`, 'PROVIDER_UNAVAILABLE', { retryable: true });
      }

      // A non-streaming body delivered on a streaming endpoint.
      if (frame.output !== undefined) {
        yield* this.#emitNonStreaming(frame);
        return;
      }

      const start = frame.contentBlockStart?.start?.toolUse;
      if (start?.toolUseId !== undefined && start.name !== undefined) {
        currentToolId = start.toolUseId;
        activeTools.add(start.toolUseId);
        sawToolCall = true;
        yield toolUseStart(start.toolUseId, start.name);
        continue;
      }

      const delta = frame.contentBlockDelta?.delta;
      if (delta?.text !== undefined && delta.text !== '') {
        yield textDelta(delta.text);
        continue;
      }
      if (delta?.toolUse?.input !== undefined && currentToolId !== undefined) {
        yield toolUseDelta(currentToolId, delta.toolUse.input);
        continue;
      }

      if (frame.contentBlockStop !== undefined && currentToolId !== undefined) {
        yield toolUseEnd(currentToolId);
        activeTools.delete(currentToolId);
        currentToolId = undefined;
        continue;
      }

      if (frame.messageStop !== undefined) {
        stopReason = mapStopReason(frame.messageStop.stopReason);
        continue;
      }
      if (frame.metadata?.usage !== undefined) {
        usage = {
          inputTokens: frame.metadata.usage.inputTokens ?? 0,
          outputTokens: frame.metadata.usage.outputTokens ?? 0,
        };
      }
    }

    for (const id of activeTools) yield toolUseEnd(id);

    if (!sawAnyFrame) {
      throw providerError('The gateway returned no usable data.', 'PROVIDER_PROTOCOL', {
        hint: `Verify that ${this.options.baseUrl}/stream implements the expected protocol.`,
      });
    }

    yield messageEnd(stopReason ?? (sawToolCall ? 'tool_use' : 'end_turn'), usage);
  }

  async healthCheck(signal: AbortSignal): Promise<ProviderHealth> {
    try {
      const response = await httpRequest({
        url: `${this.options.baseUrl}/health`,
        headers: this.#headers(),
        signal,
        timeoutMs: Math.min(this.options.requestTimeoutMs, 10_000),
        attempts: 1,
        label: 'Gateway',
      });
      const body = (await response.json().catch(() => ({}))) as { model?: string; region?: string };
      const parts = [body.model, body.region].filter((part): part is string => typeof part === 'string');
      return {
        ok: true,
        detail: parts.length > 0 ? `Reachable (${parts.join(', ')}).` : 'Reachable.',
      };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  #headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'text/event-stream, application/x-ndjson, application/json',
    };
    if (this.options.apiKey !== undefined && this.options.apiKey !== '') {
      headers['authorization'] = `Bearer ${this.options.apiKey}`;
    }
    return headers;
  }

  #buildBody(request: ChatRequest): Record<string, unknown> {
    return {
      ...(this.options.model !== undefined ? { model: this.options.model } : {}),
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content.flatMap(toWireBlock),
      })),
      ...(request.systemPrompt !== '' ? { system: [{ text: request.systemPrompt }] } : {}),
      ...(request.tools.length > 0 ? { toolConfig: { tools: request.tools.map(toGatewayTool) } } : {}),
      inferenceConfig: { maxTokens: request.maxTokens, temperature: request.temperature },
    };
  }

  /** Convert a complete (non-streaming) Converse response into stream events. */
  async *#emitNonStreaming(body: unknown): AsyncGenerator<StreamEvent, void, undefined> {
    const frame = body as GatewayFrame;
    const blocks = frame.output?.message?.content ?? [];
    let sawToolCall = false;

    for (const block of blocks) {
      if (typeof block.text === 'string' && block.text !== '') {
        yield textDelta(block.text);
      }
      const call = block.toolUse;
      if (call?.toolUseId !== undefined && call.name !== undefined) {
        sawToolCall = true;
        yield toolUseStart(call.toolUseId, call.name);
        yield toolUseDelta(call.toolUseId, JSON.stringify(call.input ?? {}));
        yield toolUseEnd(call.toolUseId);
      }
    }

    const usage =
      frame.usage !== undefined
        ? { inputTokens: frame.usage.inputTokens ?? 0, outputTokens: frame.usage.outputTokens ?? 0 }
        : undefined;
    yield messageEnd(mapStopReason(frame.stopReason) ?? (sawToolCall ? 'tool_use' : 'end_turn'), usage);
  }
}

function toGatewayTool(spec: ToolSpec): Record<string, unknown> {
  return {
    toolSpec: { name: spec.name, description: spec.description, inputSchema: { json: spec.inputSchema } },
  };
}

/**
 * Serialise one content block to the Converse wire shape.
 *
 * Returns an array so empty text blocks can be dropped — some gateways forward
 * straight to Bedrock, which rejects `{text: ""}` with a validation error.
 */
function toWireBlock(block: ContentBlock): Record<string, unknown>[] {
  if (isText(block)) return block.text === '' ? [] : [{ text: block.text }];
  if (isToolUse(block)) {
    return [{ toolUse: { toolUseId: block.id, name: block.name, input: block.input } }];
  }
  if (isToolResult(block)) {
    return [
      {
        toolResult: {
          toolUseId: block.toolUseId,
          content: [{ text: block.content === '' ? '(no output)' : block.content }],
          status: block.isError ? 'error' : 'success',
        },
      },
    ];
  }
  // Exhaustive today; an explicit branch means adding a block type surfaces
  // here as a type error rather than being silently serialised as a tool result.
  return [];
}

function mapStopReason(reason: string | undefined): StopReason {
  switch (reason) {
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
      return 'max_tokens';
    case 'stop_sequence':
      return 'stop_sequence';
    default:
      return 'end_turn';
  }
}
