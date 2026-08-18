/**
 * Model Context Protocol wire types.
 *
 * Reference: https://modelcontextprotocol.io — JSON-RPC 2.0 over
 * newline-delimited JSON on stdio.
 */

export const MCP_PROTOCOL_VERSION = '2024-11-05';

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id: number | string;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

/**
 * A notification has no `id` and must never receive a response.
 *
 * `id?: never` is load-bearing: without it `JsonRpcRequest` is structurally
 * assignable to this type, so narrowing a `JsonRpcMessage` by excluding
 * notifications would also exclude requests and collapse the union to `never`.
 */
export interface JsonRpcNotification {
  readonly jsonrpc: '2.0';
  readonly id?: never;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: number | string;
  readonly result?: unknown;
  readonly error?: JsonRpcError;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

/** Standard JSON-RPC error codes plus the MCP additions we emit. */
export const JSON_RPC_METHOD_NOT_FOUND = -32601;

export interface McpServerInfo {
  readonly name: string;
  readonly version: string;
}

export interface McpCapabilities {
  readonly tools?: { readonly listChanged?: boolean };
  readonly resources?: { readonly subscribe?: boolean; readonly listChanged?: boolean };
  readonly prompts?: { readonly listChanged?: boolean };
  readonly logging?: Record<string, never>;
}

export interface InitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: McpCapabilities;
  readonly serverInfo: McpServerInfo;
  readonly instructions?: string;
}

export interface McpToolDeclaration {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: unknown;
  /** Optional server hints about the tool's effects (MCP tool annotations). */
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
    readonly title?: string;
  };
}

export interface McpContent {
  readonly type: 'text' | 'image' | 'audio' | 'resource';
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
  readonly resource?: { readonly uri?: string; readonly text?: string; readonly mimeType?: string };
}

export interface McpToolCallResult {
  readonly content?: readonly McpContent[];
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
}

export function isResponse(message: JsonRpcMessage): message is JsonRpcResponse {
  return 'id' in message && !('method' in message);
}

export function isRequest(message: JsonRpcMessage): message is JsonRpcRequest {
  return 'id' in message && 'method' in message;
}

export function isNotification(message: JsonRpcMessage): message is JsonRpcNotification {
  return !('id' in message) && 'method' in message;
}
