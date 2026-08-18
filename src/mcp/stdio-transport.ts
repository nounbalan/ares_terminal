import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { AresError } from '../kernel/errors.js';
import type { Logger } from '../kernel/logger.js';
import {
  JSON_RPC_METHOD_NOT_FOUND,
  isNotification,
  isRequest,
  isResponse,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from './protocol.js';

/**
 * MCP stdio transport.
 *
 * **The previous implementation used the wrong framing.** It wrote
 * `Content-Length: <n>\r\n\r\n<json>` — the Language Server Protocol
 * convention — but MCP stdio framing is newline-delimited JSON. Compliant
 * servers therefore received a header line they could not parse. It happened to
 * work at all only because of a fallback branch in the *read* path that treated
 * a header-less line as raw JSON; the write path was simply non-conformant, so
 * any strict server rejected every message.
 *
 * Also fixed here:
 *  - **Request timeouts.** `send()` returned a promise that was only ever
 *    settled by a matching response, a process `error`, or `exit`. A server that
 *    accepted a request and never answered hung the CLI forever.
 *  - **Real notifications.** `notify()` sent an `id`, making it a request. Per
 *    spec a notification has no `id`, and `notifications/initialized` carrying
 *    one causes conforming servers to reply with an error.
 *  - **Server-initiated requests are answered.** They were dropped, so a server
 *    that pings during startup timed out waiting.
 *  - **stderr is retained.** It was discarded unless a debug env var was set, so
 *    "server exited with code 1" came with no explanation.
 *  - **The environment is filtered.** It passed `{...process.env, ...config.env}`,
 *    handing every MCP server — arbitrary third-party code, typically fetched at
 *    run time by `npx` — the user's full environment including AWS keys and
 *    GitHub tokens.
 */

const SENSITIVE_ENV = [
  /^AWS_/i,
  /TOKEN/i,
  /SECRET/i,
  /PASSWORD/i,
  /_KEY$/i,
  /^ARES_/i,
  /^GH_/i,
  /^NPM_/i,
];

/** Env vars an `npx`-launched server genuinely needs. */
const ENV_ALLOW_LIST = new Set([
  'PATH',
  'HOME',
  'USER',
  'USERPROFILE',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'TZ',
  'TERM',
  'SystemRoot',
  'ComSpec',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
  'NODE_OPTIONS',
  'npm_config_registry',
]);

const STDERR_RING_SIZE = 40;

export interface StdioTransportOptions {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly requestTimeoutMs: number;
  readonly logger: Logger;
}

interface Pending {
  readonly resolve: (response: JsonRpcResponse) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly method: string;
}

export class StdioTransport {
  #child: ChildProcessWithoutNullStreams | undefined;
  #reader: Interface | undefined;
  #pending = new Map<number | string, Pending>();
  #nextId = 1;
  #stderr: string[] = [];
  #closed = false;
  #exitInfo: string | undefined;
  #notificationHandler: ((notification: JsonRpcNotification) => void) | undefined;

  constructor(private readonly options: StdioTransportOptions) {}

  get running(): boolean {
    return this.#child !== undefined && !this.#closed;
  }

  /** Recent stderr output, for diagnostics when a server misbehaves. */
  get diagnostics(): string {
    return this.#stderr.join('\n');
  }

  onNotification(handler: (notification: JsonRpcNotification) => void): void {
    this.#notificationHandler = handler;
  }

  async start(): Promise<void> {
    if (this.#child) return;

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.options.command, [...this.options.args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: this.#buildEnv(),
        ...(this.options.cwd !== undefined ? { cwd: this.options.cwd } : {}),
        // Never `shell: true`: the command and args come from config and must
        // not be re-interpreted by a shell.
        shell: false,
        windowsHide: true,
      }) as ChildProcessWithoutNullStreams;
    } catch (error) {
      throw new AresError(`Could not start MCP server "${this.options.name}".`, {
        code: 'MCP_TRANSPORT',
        hint: `Command: ${this.options.command}. Check that it exists and is executable.`,
        cause: error,
      });
    }

    this.#child = child;
    this.#closed = false;

    // Line-delimited JSON, per the MCP stdio specification.
    this.#reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.#reader.on('line', (line) => this.#handleLine(line));

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        this.#stderr.push(trimmed);
        if (this.#stderr.length > STDERR_RING_SIZE) this.#stderr.shift();
        this.options.logger.trace('MCP server stderr.', { server: this.options.name, line: trimmed });
      }
    });

    child.on('error', (error) => this.#fail(new AresError(
      `MCP server "${this.options.name}" failed: ${error.message}`,
      { code: 'MCP_TRANSPORT', cause: error },
    )));

    child.on('exit', (code, signal) => {
      this.#exitInfo = signal !== null ? `killed by ${signal}` : `exit code ${code ?? 'unknown'}`;
      this.#fail(
        new AresError(
          `MCP server "${this.options.name}" stopped (${this.#exitInfo}).`,
          {
            code: 'MCP_TRANSPORT',
            hint: this.#stderr.length > 0 ? `Server output:\n${this.diagnostics}` : undefined,
          },
        ),
      );
    });

    // A broken stdin pipe would otherwise raise an unhandled EPIPE and crash the
    // CLI when the server dies between our write and its read.
    child.stdin.on('error', (error) => {
      this.options.logger.debug('MCP stdin error.', { server: this.options.name, error });
    });
  }

  /** Send a request and await its response. */
  async request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const child = this.#child;
    if (!child || this.#closed) {
      throw new AresError(`MCP server "${this.options.name}" is not running.`, { code: 'MCP_TRANSPORT' });
    }

    const id = this.#nextId++;
    const message: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const response = await new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new AresError(
            `MCP server "${this.options.name}" did not respond to "${method}" within ${Math.round(this.options.requestTimeoutMs / 1000)}s.`,
            {
              code: 'MCP_TRANSPORT',
              hint: this.#stderr.length > 0 ? `Server output:\n${this.diagnostics}` : undefined,
              retryable: true,
            },
          ),
        );
      }, this.options.requestTimeoutMs);
      timer.unref?.();

      this.#pending.set(id, { resolve, reject, timer, method });
      this.#write(message);
    });

    if (response.error) {
      throw new AresError(
        `MCP server "${this.options.name}" rejected "${method}": ${response.error.message}`,
        { code: 'MCP_PROTOCOL', context: { code: response.error.code } },
      );
    }
    return response.result;
  }

  /** Send a notification. No `id`, no response expected. */
  notify(method: string, params?: Record<string, unknown>): void {
    if (!this.#child || this.#closed) return;
    const message: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.#write(message);
  }

  async stop(): Promise<void> {
    const child = this.#child;
    this.#closed = true;
    this.#reader?.close();
    this.#reader = undefined;
    if (!child) return;

    this.#fail(new AresError(`MCP server "${this.options.name}" was shut down.`, { code: 'MCP_TRANSPORT' }));

    // Closing stdin is the graceful shutdown signal for a stdio MCP server.
    child.stdin.end();

    const exited = await new Promise<boolean>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => resolve(false), 3_000);
      timer.unref?.();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });

    if (!exited) {
      child.kill('SIGTERM');
      const forced = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 2_000);
        timer.unref?.();
        child.once('exit', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      if (!forced) child.kill('SIGKILL');
    }

    this.#child = undefined;
  }

  #write(message: JsonRpcMessage): void {
    const child = this.#child;
    if (!child) return;
    try {
      // Exactly one JSON document per line — MCP stdio framing.
      child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.options.logger.debug('Failed to write to MCP server.', {
        server: this.options.name,
        error,
      });
    }
  }

  #handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed === '') return;

    // Some servers emit banner text on stdout before speaking JSON-RPC. Skip
    // anything that cannot be a JSON document rather than logging an error per
    // line.
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      this.options.logger.trace('Ignoring non-JSON line from MCP server.', {
        server: this.options.name,
        line: trimmed.slice(0, 200),
      });
      return;
    }

    let message: JsonRpcMessage;
    try {
      message = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      this.options.logger.debug('Discarding malformed JSON from MCP server.', {
        server: this.options.name,
        line: trimmed.slice(0, 200),
      });
      return;
    }

    if (isResponse(message)) {
      const pending = this.#pending.get(message.id);
      if (!pending) {
        this.options.logger.debug('Response for an unknown request id.', {
          server: this.options.name,
          id: message.id,
        });
        return;
      }
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message);
      return;
    }

    if (isNotification(message)) {
      this.#notificationHandler?.(message);
      return;
    }

    if (isRequest(message)) {
      // Servers may call the client (sampling, roots, ping). ARES advertises no
      // such capabilities, so it answers with `method not found` — a protocol-
      // correct response. Silence, the previous behaviour, leaves the server
      // waiting until *its* timeout.
      this.#write({
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: JSON_RPC_METHOD_NOT_FOUND,
          message: `ARES does not implement "${message.method}".`,
        },
      } satisfies JsonRpcResponse);
    }
  }

  /** Reject all in-flight requests. Called on exit, error and shutdown. */
  #fail(error: Error): void {
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  /**
   * Environment for the server process: an allow-list plus explicitly configured
   * variables, minus anything credential-shaped.
   *
   * An MCP server that genuinely needs a token gets it through `env` in the
   * server's own config entry, which is an explicit, auditable grant.
   */
  #buildEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value === undefined) continue;
      if (!ENV_ALLOW_LIST.has(key)) continue;
      if (SENSITIVE_ENV.some((pattern) => pattern.test(key))) continue;
      env[key] = value;
    }
    // Configured values win, including over the allow-list.
    for (const [key, value] of Object.entries(this.options.env)) env[key] = value;
    return env;
  }
}
