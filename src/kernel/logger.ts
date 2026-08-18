import { appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ensureDir } from './fs-atomic.js';
import { resolveAppPaths } from './paths.js';
import { redactText, redactValue } from './redact.js';

/**
 * Structured logger.
 *
 * Two sinks, deliberately:
 *  - **stderr** for records at or above the console level. stderr, never
 *    stdout, because `ares run` streams model output to stdout and log lines
 *    would corrupt a piped result.
 *  - **a JSONL file** for records at or above the file level, so `--debug`
 *    after the fact is possible without reproducing the failure.
 *
 * Every message and field passes through redaction. File writes are serialised
 * through a single shared queue so interleaved awaits cannot tear or reorder
 * lines, and a logging failure never propagates into application flow.
 */

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const RANK: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  silent: 100,
};

export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  trace(message: string, fields?: LogFields): void;
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** Derive a logger that stamps every record with additional fields. */
  child(fields: LogFields): Logger;
  /** Wait for buffered file writes to land. Called on shutdown. */
  flush(): Promise<void>;
}

export interface LoggerOptions {
  /** Minimum level echoed to stderr. Default: `warn`. */
  readonly consoleLevel?: LogLevel;
  /** Minimum level written to the log file. Default: `info`; `silent` disables. */
  readonly fileLevel?: LogLevel;
  /** Explicit log file path. Defaults to `<logs>/ares.jsonl`. */
  readonly filePath?: string;
}

/**
 * Serialises appends to one file and self-disables on the first failure, so a
 * read-only or full disk degrades to console-only logging instead of throwing
 * on every subsequent log call.
 */
class FileSink {
  #tail: Promise<void> = Promise.resolve();
  #broken = false;

  constructor(private readonly path: string) {}

  write(line: string): void {
    if (this.#broken) return;
    this.#tail = this.#tail
      .then(async () => {
        await ensureDir(dirname(this.path), 0o700);
        await appendFile(this.path, line, { encoding: 'utf8', mode: 0o600 });
      })
      .catch(() => {
        this.#broken = true;
      });
  }

  flush(): Promise<void> {
    return this.#tail;
  }
}

class StructuredLogger implements Logger {
  constructor(
    private readonly consoleRank: number,
    private readonly fileRank: number,
    private readonly sink: FileSink | undefined,
    private readonly base: LogFields,
  ) {}

  trace(message: string, fields?: LogFields): void {
    this.#emit('trace', message, fields);
  }
  debug(message: string, fields?: LogFields): void {
    this.#emit('debug', message, fields);
  }
  info(message: string, fields?: LogFields): void {
    this.#emit('info', message, fields);
  }
  warn(message: string, fields?: LogFields): void {
    this.#emit('warn', message, fields);
  }
  error(message: string, fields?: LogFields): void {
    this.#emit('error', message, fields);
  }

  child(fields: LogFields): Logger {
    return new StructuredLogger(this.consoleRank, this.fileRank, this.sink, {
      ...this.base,
      ...fields,
    });
  }

  flush(): Promise<void> {
    return this.sink?.flush() ?? Promise.resolve();
  }

  #emit(level: LogLevel, message: string, fields?: LogFields): void {
    const rank = RANK[level];
    const toConsole = rank >= this.consoleRank;
    const toFile = this.sink !== undefined && rank >= this.fileRank;
    if (!toConsole && !toFile) return;

    const safeMessage = redactText(message);
    const merged = fields ? { ...this.base, ...fields } : this.base;
    const safeFields = redactValue(merged) as LogFields;

    if (toConsole) {
      process.stderr.write(`${formatForConsole(level, safeMessage, safeFields)}\n`);
    }
    if (toFile && this.sink) {
      this.sink.write(
        `${JSON.stringify({ ts: new Date().toISOString(), level, msg: safeMessage, ...safeFields })}\n`,
      );
    }
  }
}

function formatForConsole(level: LogLevel, message: string, fields: LogFields): string {
  const keys = Object.keys(fields);
  const suffix = keys.length === 0 ? '' : ` ${keys.map((k) => `${k}=${compact(fields[k])}`).join(' ')}`;
  return `[ares:${level}] ${message}${suffix}`;
}

function compact(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return String(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const consoleRank = RANK[options.consoleLevel ?? 'warn'];
  const fileLevel = options.fileLevel ?? 'info';
  const sink =
    fileLevel === 'silent'
      ? undefined
      : new FileSink(options.filePath ?? join(resolveAppPaths().logs, 'ares.jsonl'));
  return new StructuredLogger(consoleRank, RANK[fileLevel], sink, {});
}

/** A logger that discards everything. For tests and for `--quiet`. */
export function createNullLogger(): Logger {
  const noop = (): void => {};
  const logger: Logger = {
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    child: () => logger,
    flush: async () => {},
  };
  return logger;
}

/** Resolve log levels from env so `ARES_LOG_LEVEL=debug ares chat` just works. */
export function loggerOptionsFromEnv(overrides: LoggerOptions = {}): LoggerOptions {
  const raw = process.env['ARES_LOG_LEVEL']?.toLowerCase();
  const fromEnv = (LOG_LEVELS as readonly string[]).includes(raw ?? '') ? (raw as LogLevel) : undefined;
  const verbose = fromEnv === 'trace' || fromEnv === 'debug';
  return {
    consoleLevel: overrides.consoleLevel ?? fromEnv ?? 'warn',
    fileLevel: overrides.fileLevel ?? (verbose ? fromEnv : 'info'),
    ...(overrides.filePath !== undefined ? { filePath: overrides.filePath } : {}),
  };
}
