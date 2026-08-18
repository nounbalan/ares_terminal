/**
 * Error taxonomy.
 *
 * Every failure that crosses a module boundary is an `AresError` carrying a
 * stable machine-readable `code`, an optional operator-facing `hint`, and a
 * `retryable` flag the transport layers use to decide whether to back off.
 *
 * Rationale for the redesign: the previous hierarchy (`ZebError` with three
 * subclasses) had no hints, no retryability, and no way to distinguish "the
 * user typed something wrong" from "the network is down" — so the CLI printed
 * raw stack-adjacent messages for both.
 */

export type ErrorCode =
  // Configuration / user input
  | 'CONFIG_INVALID'
  | 'CONFIG_MISSING'
  | 'INVALID_ARGUMENT'
  // Provider / network
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_AUTH'
  | 'PROVIDER_RATE_LIMIT'
  | 'PROVIDER_PROTOCOL'
  | 'PROVIDER_TIMEOUT'
  // Tools
  | 'TOOL_NOT_FOUND'
  | 'TOOL_INPUT_INVALID'
  | 'TOOL_FAILED'
  | 'TOOL_TIMEOUT'
  // Security
  | 'PATH_ESCAPE'
  | 'PERMISSION_DENIED'
  | 'WORKSPACE_UNTRUSTED'
  // Agent
  | 'AGENT_BUDGET_EXHAUSTED'
  | 'AGENT_ABORTED'
  | 'AGENT_NO_PROGRESS'
  // MCP
  | 'MCP_TRANSPORT'
  | 'MCP_PROTOCOL'
  // Integrations
  | 'INTEGRATION_HTTP'
  | 'INTEGRATION_AUTH'
  | 'INTEGRATION_NOT_FOUND'
  // Catch-all
  | 'INTERNAL';

export interface AresErrorOptions {
  readonly code: ErrorCode;
  /**
   * Short actionable follow-up shown to the user beneath the message.
   *
   * `| undefined` is explicit throughout so that under
   * `exactOptionalPropertyTypes` a caller can forward a possibly-absent value
   * (`hint: maybeHint`) without either a cast or a conditional-spread dance at
   * every construction site.
   */
  readonly hint?: string | undefined;
  /** Underlying cause. Never rendered raw to the user; logged at debug level. */
  readonly cause?: unknown;
  /** True when retrying the same operation could plausibly succeed. */
  readonly retryable?: boolean | undefined;
  /** Structured context for logs. Redacted before being written. */
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

export class AresError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly retryable: boolean;
  readonly context: Readonly<Record<string, unknown>>;

  constructor(message: string, options: AresErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AresError';
    this.code = options.code;
    this.hint = options.hint;
    this.retryable = options.retryable ?? false;
    this.context = options.context ?? {};
  }
}

/* ── Factories ───────────────────────────────────────────────────────────── */

export const configError = (message: string, hint?: string, cause?: unknown): AresError =>
  new AresError(message, { code: 'CONFIG_INVALID', hint, cause });

export const invalidArgument = (message: string, hint?: string): AresError =>
  new AresError(message, { code: 'INVALID_ARGUMENT', hint });

export const providerError = (
  message: string,
  code: Extract<ErrorCode, `PROVIDER_${string}`>,
  options: Omit<AresErrorOptions, 'code'> = {},
): AresError => new AresError(message, { ...options, code });

export const toolError = (
  message: string,
  code: Extract<ErrorCode, `TOOL_${string}`> = 'TOOL_FAILED',
  options: Omit<AresErrorOptions, 'code'> = {},
): AresError => new AresError(message, { ...options, code });

export const pathEscapeError = (attempted: string, root: string): AresError =>
  new AresError(`Path resolves outside the workspace: ${attempted}`, {
    code: 'PATH_ESCAPE',
    hint: `Paths must stay inside ${root}. Use an explicit absolute path inside the workspace, or start ARES from the directory you want to work in.`,
    context: { attempted, root },
  });

export const abortedError = (what = 'Operation'): AresError =>
  new AresError(`${what} was interrupted.`, { code: 'AGENT_ABORTED' });

/* ── Normalisation & presentation ────────────────────────────────────────── */

/** Coerce anything thrown into an `AresError` without losing information. */
export function toAresError(thrown: unknown, fallbackCode: ErrorCode = 'INTERNAL'): AresError {
  if (thrown instanceof AresError) return thrown;
  if (thrown instanceof Error) {
    // Node/undici abort surfaces as a DOMException-like with name 'AbortError'.
    if (thrown.name === 'AbortError' || thrown.name === 'TimeoutError') {
      return new AresError('The operation timed out or was cancelled.', {
        code: 'PROVIDER_TIMEOUT',
        cause: thrown,
        retryable: true,
      });
    }
    return new AresError(thrown.message || String(thrown), { code: fallbackCode, cause: thrown });
  }
  return new AresError(String(thrown), { code: fallbackCode, cause: thrown });
}

/**
 * Render an error for the terminal: message, then hint, then (only for
 * unexpected internal errors) the cause chain. Never prints a stack trace
 * unless debug logging is on — a stack trace is noise for a config typo.
 */
export function formatUserError(thrown: unknown, opts: { debug?: boolean } = {}): string {
  const error = toAresError(thrown);
  const lines = [error.message];
  if (error.hint) lines.push(error.hint);
  if (opts.debug) {
    lines.push(`code: ${error.code}`);
    for (const link of causeChain(error)) lines.push(`caused by: ${link}`);
    if (error.stack) lines.push(error.stack);
  }
  return lines.join('\n');
}

function causeChain(error: Error, depth = 0): string[] {
  if (depth > 5) return [];
  const cause: unknown = (error as { cause?: unknown }).cause;
  if (cause === undefined || cause === null) return [];
  const message = cause instanceof Error ? cause.message : String(cause);
  const rest = cause instanceof Error ? causeChain(cause, depth + 1) : [];
  return [message, ...rest];
}
