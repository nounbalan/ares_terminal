/**
 * Secret redaction.
 *
 * Applied on every log write and to any error text that may be echoed back to
 * the model or the terminal. The previous implementation had no equivalent:
 * Jira/ADO error bodies were interpolated verbatim into terminal output *and*
 * posted back into Jira comments, and clone URLs containing PATs were printed
 * on failure.
 */

/** Config keys whose values must never appear in logs or telemetry. */
const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|passwd|pat|apikey|api_key|credential|authorization|auth|cookie|sessionid|private_?key)/i;

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // Credentials embedded in URLs: https://user:pass@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1$2:***@'],
  // Bearer / Basic auth headers
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***'],
  // Well-known token shapes
  [/\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, 'ghp_***'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, 'github_pat_***'],
  [/\bsk-[A-Za-z0-9]{16,}\b/g, 'sk-***'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, 'xox*-***'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA***'],
  [/\bASIA[0-9A-Z]{16}\b/g, 'ASIA***'],
  // AWS secret access keys appearing as an assignment
  [/\b(aws_secret_access_key\s*[=:]\s*)\S+/gi, '$1***'],
  // JWTs
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, 'eyJ***'],
  // Atlassian API tokens
  [/\bATATT[A-Za-z0-9_\-=]{20,}\b/g, 'ATATT***'],
  // Generic `KEY=value` / `"key": "value"` assignments for sensitive names
  [
    /\b([A-Za-z_][A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|APIKEY|API_KEY|PAT|CREDENTIAL)S?)\s*[=:]\s*["']?([^\s"',}]{6,})["']?/gi,
    '$1=***',
  ],
];

/** Redact secrets from an arbitrary string. Idempotent and allocation-light. */
export function redactText(input: string): string {
  if (input.length === 0) return input;
  let output = input;
  for (const [pattern, replacement] of PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

/** True when a config/JSON key name suggests the value is a credential. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

/**
 * Deep-redact a value for logging: sensitive keys are replaced wholesale,
 * strings are pattern-scrubbed, and cycles are broken.
 */
export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) return value.map((item) => redactValue(item, seen));
  if (value instanceof Error) return { name: value.name, message: redactText(value.message) };

  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    output[key] = isSensitiveKey(key) ? maskPreservingShape(item) : redactValue(item, seen);
  }
  return output;
}

/**
 * Mask a credential while keeping enough signal to answer "is it set?" and
 * "is it the one I think it is?" — useful for `ares config list`.
 */
export function maskSecret(value: string): string {
  if (value.length === 0) return '(empty)';
  if (value.length <= 8) return '***';
  return `***${value.slice(-4)}`;
}

function maskPreservingShape(value: unknown): unknown {
  if (typeof value === 'string') return maskSecret(value);
  if (value === undefined || value === null) return value;
  return '***';
}
