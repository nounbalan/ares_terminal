import {
  BedrockRuntimeClient,
  ConverseStreamCommand,
  type ContentBlock as BedrockBlock,
  type Message as BedrockMessage,
  type Tool as BedrockTool,
} from '@aws-sdk/client-bedrock-runtime';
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
import type { TokenUsage } from '../../domain/usage.js';
import { providerError } from '../../kernel/errors.js';
import type { Logger } from '../../kernel/logger.js';
import type { ChatRequest, LLMProvider, ProviderHealth } from '../provider.js';

/**
 * AWS Bedrock provider (Converse API).
 *
 * Fixes carried over from the previous implementation:
 *
 * - **Usage is captured.** It built `ConverseStreamCommand`, ignored the
 *   `metadata` event entirely, and never emitted a `usage` payload — so on the
 *   default provider the token counter and cost estimate in the UI were pure
 *   `chars/4` guesses presented as measured values.
 * - **Abort actually cancels.** No `abortSignal` was passed to the SDK, so
 *   pressing Esc left the HTTP request running and billing.
 * - **Errors are classified.** Every failure became a generic `ProviderError`,
 *   so `AccessDeniedException` (needs model access in the console),
 *   `ExpiredTokenException` (re-auth) and `ThrottlingException` (retry) were
 *   indistinguishable to the user.
 * - **`as any` casts are gone**; `toolConfig` is properly typed.
 */

export interface BedrockProviderOptions {
  readonly region: string;
  readonly model: string;
  readonly profile?: string;
  readonly contextWindow: number;
  readonly requestTimeoutMs: number;
  readonly retryAttempts: number;
  readonly logger: Logger;
}

export class BedrockProvider implements LLMProvider {
  readonly id = 'bedrock';
  readonly model: string;
  readonly contextWindow: number;
  readonly reportsUsage = true;

  #client: BedrockRuntimeClient;

  constructor(private readonly options: BedrockProviderOptions) {
    this.model = options.model;
    this.contextWindow = options.contextWindow;
    this.#client = new BedrockRuntimeClient({
      region: options.region,
      maxAttempts: options.retryAttempts,
      requestHandler: { requestTimeout: options.requestTimeoutMs },
      ...(options.profile !== undefined ? { profile: options.profile } : {}),
    });
  }

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, undefined> {
    const command = new ConverseStreamCommand({
      modelId: this.model,
      messages: toBedrockMessages(request),
      ...(request.systemPrompt !== '' ? { system: [{ text: request.systemPrompt }] } : {}),
      ...(request.tools.length > 0 ? { toolConfig: { tools: request.tools.map(toBedrockTool) } } : {}),
      inferenceConfig: { maxTokens: request.maxTokens, temperature: request.temperature },
    });

    let response;
    try {
      response = await this.#client.send(command, { abortSignal: request.signal });
    } catch (error) {
      throw classifyBedrockError(error, this.model, this.options.region);
    }

    if (!response.stream) {
      throw providerError('Bedrock returned no response stream.', 'PROVIDER_PROTOCOL');
    }

    /** toolUseId of the block currently streaming, or undefined for text. */
    let activeToolUseId: string | undefined;
    let sawToolCall = false;
    let stopReason: StopReason | undefined;
    let usage: TokenUsage | undefined;

    try {
      for await (const event of response.stream) {
        if (request.signal.aborted) break;

        if (event.contentBlockStart?.start?.toolUse) {
          const { toolUseId, name } = event.contentBlockStart.start.toolUse;
          if (toolUseId !== undefined && name !== undefined) {
            activeToolUseId = toolUseId;
            sawToolCall = true;
            yield toolUseStart(toolUseId, name);
          }
          continue;
        }

        const delta = event.contentBlockDelta?.delta;
        if (delta?.text !== undefined && delta.text !== '') {
          yield textDelta(delta.text);
          continue;
        }
        if (delta?.toolUse?.input !== undefined && activeToolUseId !== undefined) {
          yield toolUseDelta(activeToolUseId, delta.toolUse.input);
          continue;
        }

        if (event.contentBlockStop !== undefined) {
          if (activeToolUseId !== undefined) {
            yield toolUseEnd(activeToolUseId);
            activeToolUseId = undefined;
          }
          continue;
        }

        if (event.messageStop !== undefined) {
          stopReason = mapStopReason(event.messageStop.stopReason);
          continue;
        }

        // The metadata event carries the authoritative token counts. It arrives
        // *after* messageStop, which is why the terminal event is deferred to
        // after the loop rather than emitted on messageStop.
        if (event.metadata?.usage !== undefined) {
          usage = {
            inputTokens: event.metadata.usage.inputTokens ?? 0,
            outputTokens: event.metadata.usage.outputTokens ?? 0,
            ...(event.metadata.usage.cacheReadInputTokens !== undefined
              ? { cacheReadTokens: event.metadata.usage.cacheReadInputTokens }
              : {}),
          };
          continue;
        }

        // Bedrock signals mid-stream faults as typed union members rather than
        // throwing. Ignoring them (the previous behaviour) turned a throttle or
        // a guardrail block into a silently truncated response.
        const fault =
          event.internalServerException ??
          event.modelStreamErrorException ??
          event.validationException ??
          event.throttlingException ??
          event.serviceUnavailableException;
        if (fault !== undefined) {
          throw providerError(
            `Bedrock stream error: ${fault.message ?? 'unknown'}`,
            event.throttlingException !== undefined ? 'PROVIDER_RATE_LIMIT' : 'PROVIDER_UNAVAILABLE',
            { retryable: true, cause: fault },
          );
        }
      }
    } catch (error) {
      if (request.signal.aborted) return;
      throw classifyBedrockError(error, this.model, this.options.region);
    }

    // A tool block left open means the stream was cut mid-call; close it so the
    // consumer's accumulator doesn't retain a dangling partial.
    if (activeToolUseId !== undefined) yield toolUseEnd(activeToolUseId);

    yield messageEnd(stopReason ?? (sawToolCall ? 'tool_use' : 'end_turn'), usage);
  }

  async healthCheck(signal: AbortSignal): Promise<ProviderHealth> {
    // A 1-token Converse call is the only reliable way to verify both
    // credentials and per-model access grants. Kept minimal to avoid cost.
    const command = new ConverseStreamCommand({
      modelId: this.model,
      messages: [{ role: 'user', content: [{ text: 'ping' }] }],
      inferenceConfig: { maxTokens: 1 },
    });
    try {
      const response = await this.#client.send(command, { abortSignal: signal });
      if (response.stream) {
        // Drain minimally so the connection closes cleanly.
        for await (const _event of response.stream) break;
      }
      return { ok: true, detail: `Model access confirmed in ${this.options.region}.` };
    } catch (error) {
      const classified = classifyBedrockError(error, this.model, this.options.region);
      return {
        ok: false,
        detail: classified.hint ? `${classified.message} ${classified.hint}` : classified.message,
      };
    }
  }
}

/**
 * The Smithy `DocumentType` is a recursive JSON union that `Record<string,
 * unknown>` is not structurally assignable to, even though every value we pass
 * is valid JSON (tool schemas come from `zodToJsonSchema`, tool inputs from
 * `JSON.parse`). This is the single, documented widening point rather than an
 * `as any` scattered at each call site — which is what the previous
 * implementation used, complete with eslint-disable comments.
 */
type Document = BedrockTool extends { toolSpec?: { inputSchema?: { json?: infer J } } } ? J : never;

const asDocument = (value: unknown): Document => value as Document;

function toBedrockTool(spec: ToolSpec): BedrockTool {
  return {
    toolSpec: {
      name: spec.name,
      description: spec.description,
      inputSchema: { json: asDocument(spec.inputSchema) },
    },
  };
}

function toBedrockMessages(request: ChatRequest): BedrockMessage[] {
  const output: BedrockMessage[] = [];
  for (const message of request.messages) {
    const content: BedrockBlock[] = [];
    for (const block of message.content) {
      if (isText(block)) {
        // Bedrock rejects empty text blocks with a validation error.
        if (block.text !== '') content.push({ text: block.text });
      } else if (isToolUse(block)) {
        content.push({
          toolUse: { toolUseId: block.id, name: block.name, input: asDocument(block.input) },
        });
      } else if (isToolResult(block)) {
        content.push({
          toolResult: {
            toolUseId: block.toolUseId,
            content: [{ text: block.content === '' ? '(no output)' : block.content }],
            status: block.isError ? 'error' : 'success',
          },
        });
      }
    }
    // Skipping empty messages avoids a ValidationException on a turn where the
    // model produced only whitespace.
    if (content.length > 0) output.push({ role: message.role, content });
  }
  return output;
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

/**
 * Turn an AWS SDK error into an actionable one.
 *
 * The mapping matters because the three most common Bedrock failures each need
 * a completely different remedy, and "Bedrock stream error: <message>" told the
 * user which none of the time.
 */
function classifyBedrockError(error: unknown, model: string, region: string) {
  const name = (error as { name?: string } | undefined)?.name ?? '';
  const message = error instanceof Error ? error.message : String(error);

  if (name === 'AccessDeniedException' || message.includes("don't have access to the model")) {
    return providerError(`Access denied for model "${model}" in ${region}.`, 'PROVIDER_AUTH', {
      hint: 'Request model access in the AWS console under Bedrock → Model access, and confirm your IAM policy allows bedrock:InvokeModelWithResponseStream.',
      cause: error,
    });
  }
  if (
    name === 'ExpiredTokenException' ||
    name === 'UnrecognizedClientException' ||
    name === 'CredentialsProviderError' ||
    message.includes('Could not load credentials')
  ) {
    return providerError('AWS credentials are missing or expired.', 'PROVIDER_AUTH', {
      hint: 'Refresh them (e.g. `aws sso login`) and verify with `aws sts get-caller-identity`. Set a profile with `ares config set bedrock.profile <name>`.',
      cause: error,
    });
  }
  if (name === 'ThrottlingException' || name === 'TooManyRequestsException') {
    return providerError('Bedrock is throttling requests.', 'PROVIDER_RATE_LIMIT', {
      hint: 'Retrying with backoff. Consider requesting a quota increase for this model.',
      retryable: true,
      cause: error,
    });
  }
  if (name === 'ValidationException') {
    return providerError(`Bedrock rejected the request: ${message}`, 'PROVIDER_PROTOCOL', {
      hint: 'This usually means the model id is wrong for the region, or maxTokens exceeds the model limit.',
      cause: error,
    });
  }
  if (name === 'ResourceNotFoundException') {
    return providerError(`Model "${model}" does not exist in ${region}.`, 'PROVIDER_PROTOCOL', {
      hint: 'Check the model id, including the regional inference-profile prefix (e.g. `us.`).',
      cause: error,
    });
  }
  if (name === 'AbortError') {
    return providerError('Bedrock request was cancelled.', 'PROVIDER_TIMEOUT', { cause: error });
  }
  return providerError(`Bedrock request failed: ${message}`, 'PROVIDER_UNAVAILABLE', {
    retryable: true,
    cause: error,
  });
}
