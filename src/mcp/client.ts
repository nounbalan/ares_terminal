import type { McpServerConfig } from '../config/schema.js';
import { AresError } from '../kernel/errors.js';
import type { Logger } from '../kernel/logger.js';
import {
  MCP_PROTOCOL_VERSION,
  type InitializeResult,
  type McpToolCallResult,
  type McpToolDeclaration,
} from './protocol.js';
import { StdioTransport } from './stdio-transport.js';

/**
 * One connected MCP server.
 *
 * Adds to the previous client:
 *  - **A startup deadline.** `connect()` could block indefinitely on `initialize`.
 *  - **Protocol version checking**, reported rather than ignored.
 *  - **Capability awareness**: a server that declares no `tools` capability is not
 *    asked for a tool list, which previously produced a spurious error per server.
 *  - **`tools/list` pagination** via `nextCursor`. Without it, only the first page
 *    of a large server's tools was ever visible.
 *  - **`listChanged` handling**: when a server notifies that its tool set changed,
 *    the manager re-syncs instead of holding a stale list for the whole session.
 */
export class McpClient {
  #transport: StdioTransport;
  #info: InitializeResult | undefined;
  #onToolsChanged: (() => void) | undefined;

  constructor(
    readonly name: string,
    private readonly config: McpServerConfig,
    private readonly logger: Logger,
  ) {
    this.#transport = new StdioTransport({
      name,
      command: config.command,
      args: config.args,
      env: config.env,
      ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
      requestTimeoutMs: config.startupTimeoutMs,
      logger,
    });
    this.#transport.onNotification((notification) => {
      if (notification.method === 'notifications/tools/list_changed') {
        this.logger.debug('MCP server reported a tool list change.', { server: name });
        this.#onToolsChanged?.();
      }
    });
  }

  get connected(): boolean {
    return this.#transport.running && this.#info !== undefined;
  }

  get serverInfo(): InitializeResult | undefined {
    return this.#info;
  }

  get trusted(): boolean {
    return this.config.trusted;
  }

  get diagnostics(): string {
    return this.#transport.diagnostics;
  }

  onToolsChanged(handler: () => void): void {
    this.#onToolsChanged = handler;
  }

  async connect(): Promise<InitializeResult> {
    await this.#transport.start();

    const result = (await this.#transport.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      // Honest capability declaration: ARES consumes tools and does not offer
      // sampling or roots back to the server.
      capabilities: { tools: {} },
      clientInfo: { name: 'ares', version: __ARES_VERSION__ },
    })) as InitializeResult;

    if (typeof result?.protocolVersion !== 'string') {
      throw new AresError(`MCP server "${this.name}" returned a malformed initialize result.`, {
        code: 'MCP_PROTOCOL',
        hint: this.#transport.diagnostics !== '' ? this.#transport.diagnostics : undefined,
      });
    }
    if (result.protocolVersion !== MCP_PROTOCOL_VERSION) {
      // Not fatal: minor version drift is usually compatible. Recorded so a real
      // incompatibility is diagnosable from the log.
      this.logger.info('MCP protocol version differs from the one ARES requested.', {
        server: this.name,
        requested: MCP_PROTOCOL_VERSION,
        offered: result.protocolVersion,
      });
    }

    this.#info = result;
    // Per spec: a notification, with no id.
    this.#transport.notify('notifications/initialized');
    return result;
  }

  /** Enumerate the server's tools, following pagination. */
  async listTools(): Promise<readonly McpToolDeclaration[]> {
    if (this.#info?.capabilities.tools === undefined) {
      this.logger.debug('MCP server declares no tools capability.', { server: this.name });
      return [];
    }

    const tools: McpToolDeclaration[] = [];
    let cursor: string | undefined;
    // Bounded so a server returning the same cursor forever cannot spin.
    for (let page = 0; page < 50; page++) {
      const response = (await this.#transport.request(
        'tools/list',
        cursor !== undefined ? { cursor } : {},
      )) as { tools?: McpToolDeclaration[]; nextCursor?: string };

      for (const tool of response.tools ?? []) {
        if (typeof tool?.name === 'string' && tool.name !== '') tools.push(tool);
      }

      const next = response.nextCursor;
      if (next === undefined || next === '' || next === cursor) break;
      cursor = next;
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    return (await this.#transport.request('tools/call', {
      name,
      arguments: args,
    })) as McpToolCallResult;
  }

  async disconnect(): Promise<void> {
    this.#info = undefined;
    await this.#transport.stop();
  }
}
