import { AresError, abortedError, toAresError } from './errors.js';

/**
 * Async control-flow primitives: cancellation, timeouts, retry with jitter.
 *
 * The previous implementation scattered ad-hoc `setTimeout`/`AbortController`
 * pairs across providers (60s here, 90s there, none in Jira/ADO/MCP) and had
 * one bespoke retry loop with fixed `attempt * 1500` backoff and no jitter.
 * Centralising it means every network call gets a timeout and a consistent
 * backoff, and the "retryable" decision lives with the error taxonomy.
 */

export class Deferred<T> {
  readonly promise: Promise<T>;
  #resolve!: (value: T | PromiseLike<T>) => void;
  #reject!: (reason: unknown) => void;
  #settled = false;

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
  }

  get settled(): boolean {
    return this.#settled;
  }

  resolve(value: T | PromiseLike<T>): void {
    if (this.#settled) return;
    this.#settled = true;
    this.#resolve(value);
  }

  reject(reason: unknown): void {
    if (this.#settled) return;
    this.#settled = true;
    this.#reject(reason);
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(finish, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortedError('Wait'));
    };
    function finish(): void {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Combine an external signal with a deadline into one signal, and return a
 * disposer. Uses `AbortSignal.any` where available (Node 20+) and falls back to
 * manual wiring, always cleaning up listeners so long-lived signals don't leak.
 */
/**
 * Build the reason attached to a deadline abort.
 *
 * A plain `Error` with `name = 'TimeoutError'` rather than `DOMException`: the
 * latter is a DOM global not present in the `ES2023` lib, and `toAresError`
 * already discriminates on `name`, so this keeps the type surface Node-only.
 */
function timeoutReason(timeoutMs: number): Error {
  const reason = new Error(`Deadline of ${timeoutMs}ms exceeded`);
  reason.name = 'TimeoutError';
  return reason;
}

export function withDeadline(
  timeoutMs: number,
  signal?: AbortSignal,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(timeoutReason(timeoutMs));
  }, timeoutMs);
  // Unref so a pending timer never keeps the process alive on its own.
  (timer as unknown as { unref?: () => void }).unref?.();

  const onAbort = (): void => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

/** Reject with a timeout error if `task` has not settled within `timeoutMs`. */
export async function withTimeout<T>(
  timeoutMs: number,
  task: (signal: AbortSignal) => Promise<T>,
  label = 'Operation',
  signal?: AbortSignal,
): Promise<T> {
  const deadline = withDeadline(timeoutMs, signal);
  try {
    return await task(deadline.signal);
  } catch (error) {
    if (deadline.signal.aborted && !(signal?.aborted ?? false)) {
      throw new AresError(`${label} timed out after ${formatDuration(timeoutMs)}.`, {
        code: 'PROVIDER_TIMEOUT',
        hint: 'Retry, or raise the timeout with `ares config set network.requestTimeoutMs <ms>`.',
        cause: error,
        retryable: true,
      });
    }
    throw error;
  } finally {
    deadline.dispose();
  }
}

export interface RetryOptions {
  /** Total attempts, including the first. Default 3. */
  readonly attempts?: number;
  /** Base delay in ms; grows exponentially. Default 500. */
  readonly baseDelayMs?: number;
  /** Upper bound on any single delay. Default 15_000. */
  readonly maxDelayMs?: number;
  /** Decide whether an error is worth retrying. Defaults to `error.retryable`. */
  readonly isRetryable?: (error: AresError, attempt: number) => boolean;
  readonly signal?: AbortSignal;
  readonly onRetry?: (error: AresError, attempt: number, delayMs: number) => void;
}

/**
 * Retry with full-jitter exponential backoff.
 *
 * Full jitter (`random(0, backoff)`) rather than the original fixed
 * `attempt * 1500`: when several ARES instances hit a rate-limited endpoint,
 * fixed backoff makes them retry in lockstep and re-trigger the limit.
 */
export async function retry<T>(operation: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const base = options.baseDelayMs ?? 500;
  const max = options.maxDelayMs ?? 15_000;
  const isRetryable = options.isRetryable ?? ((error) => error.retryable);

  let last: AresError | undefined;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    options.signal?.throwIfAborted();
    try {
      return await operation(attempt);
    } catch (thrown) {
      const error = toAresError(thrown);
      last = error;
      if (error.code === 'AGENT_ABORTED' || (options.signal?.aborted ?? false)) throw error;
      if (attempt === attempts || !isRetryable(error, attempt)) throw error;

      const backoff = Math.min(max, base * 2 ** (attempt - 1));
      const delay = Math.floor(Math.random() * backoff);
      options.onRetry?.(error, attempt, delay);
      await sleep(delay, options.signal);
    }
  }
  /* istanbul ignore next — loop always returns or throws */
  throw last ?? new AresError('Retry loop exited unexpectedly.', { code: 'INTERNAL' });
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds % 1 === 0 ? seconds : seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}
