import { providerError, toAresError, type AresError } from '../kernel/errors.js';
import { retry, withDeadline } from '../kernel/async.js';

/**
 * Shared HTTP plumbing for HTTP-based providers.
 *
 * Consolidates behaviour that was previously inconsistent per provider:
 * Ollama had no timeout and no retry, Ollama Cloud had retry with fixed backoff
 * and no timeout, and the proxy provider had two different hardcoded timeouts
 * and no retry. Now every request gets a timeout, classified errors, and
 * jittered retry for exactly the statuses worth retrying.
 */

/** Statuses where retrying the identical request can plausibly succeed. */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

export interface HttpOptions {
  readonly url: string;
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly attempts?: number;
  readonly label: string;
  readonly onRetry?: (error: AresError, attempt: number, delayMs: number) => void;
}

/**
 * Perform a request, classifying failures into the provider error taxonomy.
 *
 * Non-2xx responses are read and truncated before being attached, so a
 * multi-megabyte HTML error page from a proxy doesn't end up in a log line or
 * an exception message.
 */
export async function httpRequest(options: HttpOptions): Promise<Response> {
  return retry(
    async () => {
      const deadline = withDeadline(options.timeoutMs, options.signal);
      let response: Response;
      try {
        response = await fetch(options.url, {
          method: options.method ?? 'GET',
          ...(options.headers !== undefined ? { headers: options.headers } : {}),
          ...(options.body !== undefined ? { body: options.body } : {}),
          signal: deadline.signal,
        });
      } catch (thrown) {
        // Don't dispose here: on success the body may still be streaming and
        // the deadline must stay armed until the caller finishes reading.
        deadline.dispose();
        throw classifyNetworkError(thrown, options);
      }

      if (!response.ok) {
        deadline.dispose();
        throw await classifyHttpError(response, options);
      }

      // Success: hand the response over. The deadline timer is unref'd, so it
      // cannot hold the process open; a stalled body is caught by the stream
      // idle timeout in `readLines`.
      return response;
    },
    {
      attempts: options.attempts ?? 3,
      signal: options.signal,
      ...(options.onRetry !== undefined ? { onRetry: options.onRetry } : {}),
    },
  );
}

function classifyNetworkError(thrown: unknown, options: HttpOptions): AresError {
  const error = toAresError(thrown);
  if (error.code === 'PROVIDER_TIMEOUT') return error;
  if (options.signal.aborted) return error;

  const cause = thrown instanceof Error ? thrown : undefined;
  const systemCode = (cause?.cause as { code?: string } | undefined)?.code;

  if (systemCode === 'ECONNREFUSED') {
    return providerError(`${options.label} is not reachable at ${hostOf(options.url)}.`, 'PROVIDER_UNAVAILABLE', {
      hint: 'Is the service running? For local Ollama, start it with `ollama serve`.',
      cause: thrown,
      retryable: false,
    });
  }
  if (systemCode === 'ENOTFOUND' || systemCode === 'EAI_AGAIN') {
    return providerError(`Cannot resolve ${hostOf(options.url)}.`, 'PROVIDER_UNAVAILABLE', {
      hint: 'Check the configured base URL and your DNS/network connection.',
      cause: thrown,
      retryable: systemCode === 'EAI_AGAIN',
    });
  }
  if (systemCode === 'CERT_HAS_EXPIRED' || systemCode?.startsWith('UNABLE_TO_VERIFY')) {
    return providerError(`TLS verification failed for ${hostOf(options.url)}.`, 'PROVIDER_UNAVAILABLE', {
      hint: 'The endpoint presented an untrusted certificate. Verify the URL before proceeding.',
      cause: thrown,
    });
  }
  return providerError(`${options.label} request failed: ${error.message}`, 'PROVIDER_UNAVAILABLE', {
    cause: thrown,
    retryable: true,
  });
}

async function classifyHttpError(response: Response, options: HttpOptions): Promise<AresError> {
  const detail = truncate(await safeText(response), 400);
  const status = response.status;

  if (status === 401 || status === 403) {
    return providerError(`${options.label} rejected the credentials (HTTP ${status}).`, 'PROVIDER_AUTH', {
      hint: authHint(options.label),
      context: { status, detail },
    });
  }
  if (status === 404) {
    return providerError(`${options.label} endpoint or model not found (HTTP 404).`, 'PROVIDER_PROTOCOL', {
      hint: 'Check the configured model id and base URL.',
      context: { status, detail },
    });
  }
  if (status === 429) {
    const retryAfter = response.headers.get('retry-after');
    return providerError(`${options.label} rate limit reached.`, 'PROVIDER_RATE_LIMIT', {
      hint: retryAfter ? `The service asked to wait ${retryAfter}s.` : 'Retrying with backoff.',
      retryable: true,
      context: { status, detail },
    });
  }
  return providerError(`${options.label} returned HTTP ${status}. ${detail}`, 'PROVIDER_UNAVAILABLE', {
    retryable: RETRYABLE_STATUS.has(status),
    context: { status },
  });
}

function authHint(label: string): string {
  if (label.includes('Ollama Cloud')) return 'Set a key with `ares config set ollamaCloud.apiKey <KEY>`.';
  if (label.includes('Gateway')) return 'Set a key with `ares config set gateway.apiKey <KEY>`.';
  return 'Verify the configured credentials for this provider.';
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function truncate(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? `${collapsed.slice(0, max)}…` : collapsed;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Read a response body as newline-delimited lines.
 *
 * Two properties the previous implementations lacked:
 *
 * 1. **An idle timeout.** A hung upstream that accepts the connection and then
 *    sends nothing previously hung the CLI forever with a spinner. Here, going
 *    `idleTimeoutMs` without a chunk aborts with a timeout error.
 *
 * 2. **Bounded buffering.** A response with no newlines previously grew a string
 *    unboundedly; the proxy provider additionally attempted `JSON.parse` on the
 *    entire accumulated buffer *after every chunk*, which is O(n²) on the body
 *    size and pegged a core on long responses.
 */
export async function* readLines(
  response: Response,
  options: { signal: AbortSignal; idleTimeoutMs: number; maxLineBytes?: number },
): AsyncGenerator<string, void, undefined> {
  const body = response.body;
  if (!body) {
    throw providerError('The provider returned an empty response body.', 'PROVIDER_PROTOCOL');
  }
  const maxLineBytes = options.maxLineBytes ?? 32 * 1024 * 1024;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const chunk = await raceIdle(reader.read(), options.idleTimeoutMs, options.signal);
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });

      if (buffer.length > maxLineBytes) {
        throw providerError(
          'The provider sent an unreasonably large response without a line break.',
          'PROVIDER_PROTOCOL',
          { hint: 'This usually means the endpoint is not a streaming API.' },
        );
      }

      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        // Trim a trailing \r so CRLF-framed SSE works unchanged.
        yield line.endsWith('\r') ? line.slice(0, -1) : line;
        newlineIndex = buffer.indexOf('\n');
      }
    }
    const tail = buffer + decoder.decode();
    if (tail.trim() !== '') yield tail;
  } finally {
    // Cancel rather than release: on early exit (abort, or the consumer
    // breaking out of the loop) this closes the socket instead of leaking it.
    await reader.cancel().catch(() => {});
  }
}

async function raceIdle<T>(
  operation: Promise<T>,
  idleTimeoutMs: number,
  signal: AbortSignal,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        providerError(`The provider stopped sending data for ${idleTimeoutMs}ms.`, 'PROVIDER_TIMEOUT', {
          hint: 'Raise `network.streamIdleTimeoutMs` if your model needs longer to produce the first token.',
          retryable: true,
        }),
      );
    }, idleTimeoutMs);
    timer.unref?.();
  });
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(toAresError(signal.reason ?? new Error('Aborted')));
      return;
    }
    signal.addEventListener('abort', () => reject(toAresError(signal.reason ?? new Error('Aborted'))), {
      once: true,
    });
  });
  try {
    return await Promise.race([operation, idle, aborted]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Parse a `data:` line from an SSE stream. Returns undefined for comments/empties. */
export function parseSseData(line: string): string | undefined {
  if (line === '' || line.startsWith(':')) return undefined;
  if (!line.startsWith('data:')) return undefined;
  const payload = line.slice(5).trim();
  return payload === '' ? undefined : payload;
}
