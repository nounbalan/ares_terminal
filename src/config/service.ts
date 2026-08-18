import { z } from 'zod';
import { AresError, invalidArgument } from '../kernel/errors.js';
import type { Logger } from '../kernel/logger.js';
import { isSensitiveKey, maskSecret } from '../kernel/redact.js';
import { configKeyPaths, configSchema, type AresConfig } from './schema.js';
import { parseConfig, parseConfigLenient, type ConfigStore, type RawConfig } from './store.js';

/**
 * Read/write access to configuration.
 *
 * Everything is explicit and injected — the previous implementation used a
 * module-level mutable `store` singleton plus free functions (`loadConfig()`,
 * `setConfigValue()`) imported directly by 20+ modules. That made the whole
 * config layer untestable without touching the real user's `~/.config`, and it
 * meant deep modules like `tools/jira` reached out to global state instead of
 * receiving what they needed.
 *
 * The service caches the parsed config and invalidates on write, so a chat
 * session doesn't re-read and re-validate the file on every tool call.
 */
export interface ConfigService {
  /** Validated config, cached after first read. */
  load(): Promise<AresConfig>;
  /** Force a re-read (used after `/config` mutates settings mid-session). */
  reload(): Promise<AresConfig>;
  get(path: string): Promise<unknown>;
  set(path: string, value: unknown): Promise<void>;
  unset(path: string): Promise<void>;
  reset(): Promise<void>;
  /** Full config with secrets masked — safe to print. */
  redactedSnapshot(): Promise<RawConfig>;
  readonly storePath: string;
}

export function createConfigService(store: ConfigStore, logger: Logger): ConfigService {
  let cache: AresConfig | undefined;
  /** True once the user has explicitly changed the provider during this session. */
  let providerOverridden = false;
  const validPaths = new Set(configKeyPaths());

  async function loadInternal(force: boolean): Promise<AresConfig> {
    if (!force && cache) return cache;
    const raw = await store.read();
    const { config } = parseConfigLenient(raw, logger);
    // Only apply env overrides if the user hasn't explicitly set the provider
    // (either in the config file or via /provider during this session).
    const hasExplicitProvider = raw['provider'] !== undefined || providerOverridden;
    cache = hasExplicitProvider ? config : applyEnvironmentOverrides(config);
    return cache;
  }

  return {
    storePath: store.path,

    load: () => loadInternal(false),
    reload: () => loadInternal(true),

    async get(path: string): Promise<unknown> {
      assertKnownPath(path, validPaths);
      const config = await loadInternal(false);
      return readPath(config as unknown as RawConfig, splitPath(path));
    },

    async set(path: string, value: unknown): Promise<void> {
      assertKnownPath(path, validPaths);
      const raw = await store.read();
      const candidate = structuredClone(raw);
      writePath(candidate, splitPath(path), value);

      // Validate the whole document, not just the field, so cross-field
      // constraints hold and a bad value is rejected before it is persisted.
      // The previous implementation wrote unvalidated values straight through,
      // so `config set agent.temperature banana` corrupted the file and every
      // later `loadConfig()` threw.
      try {
        parseConfig(candidate);
      } catch (error) {
        throw new AresError(`Cannot set ${path}: the resulting configuration is invalid.`, {
          code: 'CONFIG_INVALID',
          hint: error instanceof AresError ? error.hint : undefined,
          cause: error,
        });
      }

      await store.write(candidate);
      cache = undefined;
      if (path === 'provider') providerOverridden = true;
      logger.debug('Configuration updated.', { path, sensitive: isSensitiveKey(path) });
    },

    async unset(path: string): Promise<void> {
      assertKnownPath(path, validPaths);
      const raw = await store.read();
      const candidate = structuredClone(raw);
      if (!deletePath(candidate, splitPath(path))) return;
      parseConfig(candidate);
      await store.write(candidate);
      cache = undefined;
    },

    async reset(): Promise<void> {
      await store.clear();
      cache = undefined;
      logger.info('Configuration reset to defaults.');
    },

    async redactedSnapshot(): Promise<RawConfig> {
      const config = await loadInternal(false);
      return maskDeep(config as unknown as RawConfig) as RawConfig;
    },
  };
}

/* ── Dotted-path helpers ─────────────────────────────────────────────────── */

function splitPath(path: string): readonly string[] {
  const parts = path.split('.').filter((part) => part !== '');
  if (parts.length === 0) throw invalidArgument('A configuration key is required.');
  return parts;
}

/**
 * Reject unknown keys with a suggestion.
 *
 * `mcpServers.<name>.<field>` is matched positionally because those keys are
 * user-chosen. Everything else must be a declared path — this is what turns
 * `ares config set bedrok.region us-east-1` from a silent no-op that leaves the
 * user debugging for an hour into an immediate, correctable error.
 */
function assertKnownPath(path: string, validPaths: ReadonlySet<string>): void {
  if (validPaths.has(path)) return;

  const parts = path.split('.');
  if (parts[0] === 'mcpServers' && parts.length >= 2) return;

  // Allow setting a whole subtree, e.g. `ares config set jira '{"baseUrl":...}'`.
  const isPrefix = [...validPaths].some((known) => known.startsWith(`${path}.`));
  if (isPrefix) return;

  const suggestion = closestMatch(path, validPaths);
  throw invalidArgument(
    `Unknown configuration key: ${path}`,
    suggestion !== undefined
      ? `Did you mean \`${suggestion}\`? Run \`ares config keys\` for the full list.`
      : 'Run `ares config keys` to list every valid key.',
  );
}

function closestMatch(input: string, candidates: ReadonlySet<string>): string | undefined {
  let best: string | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  const threshold = Math.max(2, Math.floor(input.length / 3));
  for (const candidate of candidates) {
    const score = editDistance(input, candidate);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return bestScore <= threshold ? best : undefined;
}

/** Levenshtein distance, two-row variant. */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}

function readPath(source: RawConfig, path: readonly string[]): unknown {
  let current: unknown = source;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function writePath(target: RawConfig, path: readonly string[], value: unknown): void {
  let current = target;
  for (let index = 0; index < path.length - 1; index++) {
    const key = path[index] as string;
    const next = current[key];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) {
      current[key] = {};
    }
    current = current[key] as RawConfig;
  }
  current[path[path.length - 1] as string] = value;
}

function deletePath(target: RawConfig, path: readonly string[]): boolean {
  let current: RawConfig = target;
  for (let index = 0; index < path.length - 1; index++) {
    const next = current[path[index] as string];
    if (typeof next !== 'object' || next === null) return false;
    current = next as RawConfig;
  }
  const leaf = path[path.length - 1] as string;
  if (!(leaf in current)) return false;
  delete current[leaf];
  return true;
}

function maskDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskDeep);
  if (typeof value !== 'object' || value === null) return value;
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveKey(key)) {
      output[key] = typeof item === 'string' ? maskSecret(item) : item === undefined ? item : '***';
    } else {
      output[key] = maskDeep(item);
    }
  }
  return output;
}

/**
 * Coerce a CLI string into the type the schema expects for `path`.
 *
 * The previous `config set` did `JSON.parse(value)` with a string fallback,
 * which meant `config set github.owner 123` stored the *number* 123 and
 * `config set jira.baseUrl https://x` happened to work only because parsing
 * failed. Here the target type is looked up in the schema, so booleans and
 * numbers are converted where wanted and left alone where not.
 */
export function coerceConfigValue(path: string, raw: string): unknown {
  const target = resolveSchemaAt(configSchema, path.split('.'));
  if (!target) {
    // Unknown path — `set` will reject it anyway; pass through untouched.
    return raw;
  }
  if (target instanceof z.ZodBoolean) {
    const normalised = raw.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalised)) return true;
    if (['false', '0', 'no', 'off'].includes(normalised)) return false;
    throw invalidArgument(`${path} expects a boolean.`, 'Use true or false.');
  }
  if (target instanceof z.ZodNumber) {
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed)) throw invalidArgument(`${path} expects a number.`);
    return parsed;
  }
  if (target instanceof z.ZodArray || target instanceof z.ZodObject || target instanceof z.ZodRecord) {
    try {
      return JSON.parse(raw);
    } catch {
      // A comma-separated list is the ergonomic form for string arrays.
      if (target instanceof z.ZodArray) {
        return raw.split(',').map((part) => part.trim()).filter((part) => part !== '');
      }
      throw invalidArgument(`${path} expects JSON.`, `Example: ares config set ${path} '{"key":"value"}'`);
    }
  }
  return raw;
}

function resolveSchemaAt(schema: z.ZodTypeAny, path: readonly string[]): z.ZodTypeAny | undefined {
  let current = unwrapSchema(schema);
  for (const key of path) {
    if (current instanceof z.ZodObject) {
      const next = (current.shape as z.ZodRawShape)[key];
      if (!next) return undefined;
      current = unwrapSchema(next as z.ZodTypeAny);
      continue;
    }
    if (current instanceof z.ZodRecord) {
      current = unwrapSchema(current.valueSchema as z.ZodTypeAny);
      continue;
    }
    return undefined;
  }
  return current;
}

function unwrapSchema(schema: z.ZodTypeAny): z.ZodTypeAny {
  let current = schema;
  for (let depth = 0; depth < 10; depth++) {
    if (current instanceof z.ZodDefault) current = current.removeDefault() as z.ZodTypeAny;
    else if (current instanceof z.ZodOptional) current = current.unwrap() as z.ZodTypeAny;
    else if (current instanceof z.ZodNullable) current = current.unwrap() as z.ZodTypeAny;
    else if (current instanceof z.ZodEffects) current = current.innerType() as z.ZodTypeAny;
    else return current;
  }
  return current;
}

/* ── Environment variable overrides ──────────────────────────────────────── */

/**
 * Apply environment variable overrides to the loaded config.
 *
 * Supports:
 *  - `ARES_CODE_USE_BEDROCK=1` → sets provider to `bedrock`
 *  - `AWS_REGION` or `AWS_DEFAULT_REGION` → overrides `bedrock.region`
 *
 * This allows usage like:
 *   export ARES_CODE_USE_BEDROCK=1
 *   export AWS_ACCESS_KEY_ID="..."
 *   export AWS_SECRET_ACCESS_KEY="..."
 *   export AWS_REGION="us-east-1"
 *   ares
 *
 * The AWS SDK handles credential resolution from the environment automatically;
 * ARES only needs to know which provider and region to target.
 */
function applyEnvironmentOverrides(config: AresConfig): AresConfig {
  let result = config;

  const useBedrock = process.env['ARES_CODE_USE_BEDROCK'];
  if (useBedrock === '1' || useBedrock?.toLowerCase() === 'true') {
    result = { ...result, provider: 'bedrock' };
  }

  const region = process.env['AWS_REGION'] ?? process.env['AWS_DEFAULT_REGION'];
  if (region !== undefined && region.trim() !== '') {
    result = { ...result, bedrock: { ...result.bedrock, region: region.trim() } };
  }

  return result;
}
