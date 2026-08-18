/**
 * Detect credentials in content the agent is about to write or commit.
 *
 * There was no equivalent before: the agent could freely write a `.env` with a
 * real key into a repository and then `git add -A && git commit && git push`
 * (all auto-approved inside the pipelines). This gives the permission layer a
 * concrete reason to escalate a write, and gives the UI something specific to
 * warn about.
 *
 * High precision is the priority. A false positive on every base64 string would
 * train users to click through the warning, which is worse than not having it.
 */

export interface SecretMatch {
  /** What kind of credential this looks like. */
  readonly kind: string;
  /** 1-based line number within the scanned content. */
  readonly line: number;
  /** Redacted excerpt, safe to display. */
  readonly excerpt: string;
}

interface Detector {
  readonly kind: string;
  readonly pattern: RegExp;
  /** Extra check to suppress obvious placeholders. */
  readonly confirm?: (match: string) => boolean;
}

const PLACEHOLDER =
  /^(x{3,}|\*{3,}|\.{3,}|<[^>]*>|\$\{[^}]*\}|changeme|your[_-]?\w*|example|placeholder|dummy|test|sample|redacted|todo|none|null|undefined|secret|password|token)$/i;

const DETECTORS: readonly Detector[] = [
  { kind: 'AWS access key id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    kind: 'AWS secret access key',
    pattern: /\baws_secret_access_key\s*[=:]\s*["']?([A-Za-z0-9/+=]{40})["']?/gi,
  },
  { kind: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { kind: 'GitHub fine-grained PAT', pattern: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/g },
  { kind: 'Atlassian API token', pattern: /\bATATT[A-Za-z0-9_\-=]{40,}\b/g },
  { kind: 'Slack token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{20,}\b/g },
  { kind: 'OpenAI-style API key', pattern: /\bsk-[A-Za-z0-9]{32,}\b/g },
  { kind: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'Stripe secret key', pattern: /\b(?:sk|rk)_live_[0-9a-zA-Z]{20,}\b/g },
  { kind: 'private key block', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { kind: 'JSON Web Token', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  {
    kind: 'credentials in URL',
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:([^/\s@]{6,})@/gi,
    confirm: (match) => !PLACEHOLDER.test(extractGroup(match, /:\/\/[^/\s:@]+:([^/\s@]+)@/) ?? ''),
  },
  {
    kind: 'hardcoded credential assignment',
    pattern:
      /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|private[_-]?token)\s*[=:]\s*["']([^"'\s]{8,})["']/gi,
    confirm: (match) => {
      const value = extractGroup(match, /["']([^"'\s]{8,})["']/);
      if (value === undefined) return false;
      if (PLACEHOLDER.test(value)) return false;
      // Require some entropy: a value that is one dictionary-ish word is
      // usually a variable name or a fixture, not a live credential.
      return hasMixedCharacterClasses(value) || value.length >= 24;
    },
  },
];

/** Files where a credential-shaped string is expected and not a finding. */
const EXEMPT_PATH = /(^|\/)(\.git\/|node_modules\/|.*\.lock$|.*\.snap$|.*\.min\.(js|css)$)/;

export function scanForSecrets(content: string, path?: string): readonly SecretMatch[] {
  if (path !== undefined && EXEMPT_PATH.test(path.replace(/\\/g, '/'))) return [];
  // Skip very large blobs: minified bundles and binaries produce noise, and the
  // scan runs on the write path where latency is user-visible.
  if (content.length > 512 * 1024) return [];

  const findings: SecretMatch[] = [];
  const seen = new Set<string>();

  for (const detector of DETECTORS) {
    // Fresh regex per pass: the module-level literals carry /g lastIndex state.
    const pattern = new RegExp(detector.pattern.source, detector.pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
      const raw = match[0];
      if (raw === '') break; // guard against zero-width matches looping forever
      if (detector.confirm && !detector.confirm(raw)) continue;

      const key = `${detector.kind}:${raw}`;
      if (seen.has(key)) continue;
      seen.add(key);

      findings.push({
        kind: detector.kind,
        line: lineNumberAt(content, match.index),
        excerpt: excerptOf(raw),
      });
      if (findings.length >= 20) return findings;
    }
  }
  return findings;
}

function extractGroup(text: string, pattern: RegExp): string | undefined {
  return pattern.exec(text)?.[1];
}

function hasMixedCharacterClasses(value: string): boolean {
  let classes = 0;
  if (/[a-z]/.test(value)) classes++;
  if (/[A-Z]/.test(value)) classes++;
  if (/[0-9]/.test(value)) classes++;
  if (/[^A-Za-z0-9]/.test(value)) classes++;
  return classes >= 3;
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let position = 0; position < index && position < content.length; position++) {
    if (content[position] === '\n') line++;
  }
  return line;
}

function excerptOf(raw: string): string {
  const head = raw.slice(0, 8);
  return raw.length <= 8 ? `${head}…` : `${head}…(${raw.length} chars)`;
}
