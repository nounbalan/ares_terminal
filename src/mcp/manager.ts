import { z } from 'zod';
import type { AresConfig, McpServerConfig } from '../config/schema.js';
import { fail, ok, type ErasedTool, type ToolResult, type ToolRisk } from '../domain/tool.js';
import { toAresError } from '../kernel/errors.js';
import type { Logger } from '../kernel/logger.js';
import { jsonSchemaToZod } from '../tools/json-schema.js';
import type { ToolRegistry } from '../tools/registry.js';
import { McpClient } from './client.js';
import type { McpContent, McpToolDeclaration } from './protocol.js';

/**
 * Connects configured MCP servers and adapts their tools into the registry.
 *
 * Changes from the previous manager:
 *
 * - **MCP tools are no longer unconditionally `dangerous: false`.** The old
 *   adapter hardcoded that with the comment "MCP tools are sandboxed by the
 *   server", which is not true: a stdio MCP server is an arbitrary local process,
 *   commonly fetched at run time by `npx`. Risk is now derived from the server's
 *   own tool annotations and from whether the user marked the server `trusted`,
 *   defaulting to prompting.
 *
 * - **Tools are registered once.** It called `client.listTools()` in
 *   `connectServer` *and again* in `registerTools`, so every server was queried
 *   twice on startup and a server whose list changed between the two calls ended
 *   up with an inconsistent `toolMap`.
 *
 * - **Startup failures are isolated and reported.** A failing server left a
 *   half-registered entry in `clients`; now it is cleaned up and surfaced.
 *
 * - **`disconnectAll` is safe.** It iterated `this.clients` while
 *   `disconnectServer` deleted from it — mutation during iteration, so with more
 *   than one server some were left running as orphaned processes.
 *
 * - **Non-text content is described rather than dropped.** It filtered to
 *   `type === 'text'` and joined, so an image or resource result became the empty
 *   string and the model was told the tool produced no output.
 */

export interface ConnectionReport {
  readonly name: string;
  readonly connected: boolean;
  readonly toolCount: number;
  readonly detail: string;
}

export class McpManager {
  #clients = new Map<string, McpClient>();
  /** Namespaced tool name → owning server, for cleanup on disconnect. */
  #ownership = new Map<string, string>();

  constructor(
    private readonly registry: ToolRegistry,
    private readonly logger: Logger,
  ) {}

  /** Connect every enabled server, isolating failures. */
  async connectAll(config: AresConfig): Promise<readonly ConnectionReport[]> {
    const entries = Object.entries(config.mcpServers).filter(([, server]) => server.enabled);
    if (entries.length === 0) return [];

    // Connected in parallel: startup is dominated by `npx` fetching packages, and
    // serially connecting four servers at 20s each made `ares chat` feel broken.
    const reports = await Promise.all(
      entries.map(([name, server]) => this.#connectOne(name, server)),
    );
    return reports;
  }

  async #connectOne(name: string, server: McpServerConfig): Promise<ConnectionReport> {
    const client = new McpClient(name, server, this.logger.child({ mcp: name }));
    try {
      const info = await client.connect();
      const tools = await client.listTools();
      this.#clients.set(name, client);
      const registered = this.#registerTools(name, client, tools, server);

      client.onToolsChanged(() => {
        void this.#resync(name, client, server);
      });

      this.logger.info('MCP server connected.', {
        server: name,
        tools: registered,
        implementation: info.serverInfo?.name,
      });
      return {
        name,
        connected: true,
        toolCount: registered,
        detail: `${info.serverInfo?.name ?? 'unknown'} ${info.serverInfo?.version ?? ''}`.trim(),
      };
    } catch (thrown) {
      const error = toAresError(thrown, 'MCP_TRANSPORT');
      // Leave nothing half-connected: a dangling child process would otherwise
      // survive the whole session.
      await client.disconnect().catch(() => {});
      this.logger.warn('MCP server failed to connect.', { server: name, error: error.message });
      return { name, connected: false, toolCount: 0, detail: error.message };
    }
  }

  /** Re-read a server's tool list after a `listChanged` notification. */
  async #resync(name: string, client: McpClient, server: McpServerConfig): Promise<void> {
    try {
      const tools = await client.listTools();
      this.#unregisterOwned(name);
      const count = this.#registerTools(name, client, tools, server);
      this.logger.info('Re-synchronised MCP tools.', { server: name, tools: count });
    } catch (error) {
      this.logger.warn('Failed to re-synchronise MCP tools.', { server: name, error });
    }
  }

  #registerTools(
    name: string,
    client: McpClient,
    tools: readonly McpToolDeclaration[],
    server: McpServerConfig,
  ): number {
    let count = 0;
    for (const declaration of tools) {
      // Namespaced so an MCP server can never shadow a built-in tool. Sanitised
      // because provider function-calling APIs reject other characters.
      const toolName = `${sanitise(name)}__${sanitise(declaration.name)}`;
      if (this.registry.has(toolName)) {
        this.logger.warn('Skipping MCP tool: name already registered.', { tool: toolName });
        continue;
      }
      this.registry.registerErased(this.#adapt(toolName, declaration, client, server));
      this.#ownership.set(toolName, name);
      count++;
    }
    return count;
  }

  #adapt(
    toolName: string,
    declaration: McpToolDeclaration,
    client: McpClient,
    server: McpServerConfig,
  ): ErasedTool {
    const schema = safeSchema(declaration.inputSchema, this.logger, toolName);
    const risk = deriveRisk(declaration, server.trusted);
    const description =
      declaration.description !== undefined && declaration.description !== ''
        ? declaration.description
        : `Tool "${declaration.name}" provided by the ${client.name} MCP server.`;

    return {
      name: toolName,
      description,
      input: schema,
      risk,
      summarise: (input) => `${declaration.annotations?.title ?? declaration.name}(${keysOf(input)})`,
      execute: async (input): Promise<ToolResult> => {
        if (!client.connected) {
          return fail(
            `The ${client.name} MCP server is not connected. Its tools are unavailable for the rest of this session.`,
          );
        }
        try {
          const result = await client.callTool(
            declaration.name,
            (input ?? {}) as Record<string, unknown>,
          );
          const rendered = renderContent(result.content ?? []);
          const body =
            rendered === '' && result.structuredContent !== undefined
              ? JSON.stringify(result.structuredContent, null, 2)
              : rendered;
          const content = body === '' ? '(the tool returned no content)' : body;
          return result.isError === true ? fail(content) : ok(content);
        } catch (thrown) {
          const error = toAresError(thrown, 'MCP_PROTOCOL');
          return fail(`${client.name} MCP error: ${error.message}`);
        }
      },
    };
  }

  connected(): readonly { name: string; tools: number }[] {
    const counts = new Map<string, number>();
    for (const server of this.#ownership.values()) {
      counts.set(server, (counts.get(server) ?? 0) + 1);
    }
    return [...this.#clients.keys()].map((name) => ({ name, tools: counts.get(name) ?? 0 }));
  }

  async disconnect(name: string): Promise<void> {
    const client = this.#clients.get(name);
    if (!client) return;
    this.#clients.delete(name);
    this.#unregisterOwned(name);
    await client.disconnect().catch((error: unknown) =>
      this.logger.debug('Error while disconnecting MCP server.', { server: name, error }),
    );
  }

  /**
   * Disconnect everything. Snapshots the key list first — the previous version
   * iterated the live map while the per-server path deleted from it, which left
   * servers running.
   */
  async disconnectAll(): Promise<void> {
    const names = [...this.#clients.keys()];
    await Promise.all(names.map((name) => this.disconnect(name)));
  }

  #unregisterOwned(server: string): void {
    for (const [toolName, owner] of [...this.#ownership]) {
      if (owner !== server) continue;
      this.registry.unregister(toolName);
      this.#ownership.delete(toolName);
    }
  }
}

/**
 * Risk tier for an MCP tool.
 *
 * MCP tool annotations are *hints from the server*, so they are only trusted to
 * lower risk for a server the user explicitly marked `trusted`. For an untrusted
 * server everything is at least `execute`, meaning it prompts — the correct
 * default for arbitrary third-party code.
 */
function deriveRisk(declaration: McpToolDeclaration, trusted: boolean): ToolRisk {
  const annotations = declaration.annotations;
  if (annotations?.destructiveHint === true) return 'destructive';
  if (!trusted) return 'execute';
  if (annotations?.readOnlyHint === true) return 'read';
  return 'write';
}

function safeSchema(schema: unknown, logger: Logger, toolName: string): z.ZodObject<z.ZodRawShape> {
  try {
    return jsonSchemaToZod(schema);
  } catch (error) {
    logger.warn('Could not convert an MCP tool schema; accepting any object.', { tool: toolName, error });
    // Passthrough rather than an empty object: rejecting all input would make the
    // tool permanently unusable, which is worse than validating loosely and
    // letting the server reject bad arguments itself.
    return z.object({}).passthrough();
  }
}

/**
 * Render MCP content blocks as text for the model.
 *
 * Non-text blocks are *described* rather than dropped, so the model knows an
 * image or resource came back and can reason about it, instead of concluding the
 * tool returned nothing.
 */
function renderContent(content: readonly McpContent[]): string {
  const parts: string[] = [];
  for (const block of content) {
    switch (block.type) {
      case 'text':
        if (block.text !== undefined && block.text !== '') parts.push(block.text);
        break;
      case 'image':
        parts.push(`[image returned: ${block.mimeType ?? 'unknown type'} — ARES cannot display images to the model]`);
        break;
      case 'audio':
        parts.push(`[audio returned: ${block.mimeType ?? 'unknown type'}]`);
        break;
      case 'resource': {
        const resource = block.resource;
        if (resource?.text !== undefined && resource.text !== '') {
          parts.push(`[resource ${resource.uri ?? ''}]\n${resource.text}`);
        } else {
          parts.push(`[resource returned: ${resource?.uri ?? 'unknown uri'}]`);
        }
        break;
      }
    }
  }
  return parts.join('\n');
}

/** Coerce a server or tool name into the character set providers accept. */
function sanitise(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 28);
}

function keysOf(input: unknown): string {
  if (typeof input !== 'object' || input === null) return '';
  return Object.keys(input).slice(0, 5).join(', ');
}
