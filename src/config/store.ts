import { join } from 'node:path';
import { z } from 'zod';
import { AresError } from '../kernel/errors.js';
import { readJson, removeFile, writeJsonAtomic } from '../kernel/fs-atomic.js';
import type { Logger } from '../kernel/logger.js';
import { resolveAppPaths } from '../kernel/paths.js';
import { configSchema, type AresConfig } from './schema.js';

/**
 * Persistence for configuration.
 *
 * Deliberately not the `conf` package:
 *  - `conf` writes with default permissions, and this file holds Jira tokens,
 *    GitHub PATs and Azure DevOps PATs. Here it is `0o600` in a `0o700`
 *    directory, enforced on every write.
 *  - Writes are atomic (temp + rename), so a crash or a full disk cannot leave
 *    a truncated config that bricks the CLI.
 *  - A corrupt file is quarantined with a clear message rather than throwing an
 *    unhandled `JSON.parse` error from module scope.
 *
 * The stored document is the *raw* (partial) config: only keys the user
 * actually set. Defaults are applied on read, so upgrading ARES picks up new
 * defaults instead of freezing whatever was current at install time.
 */

export type RawConfig = Record<string, unknown>;

export interface ConfigStore {
  readonly path: string;
  read(): Promise<RawConfig>;
  write(raw: RawConfig): Promise<void>;
  clear(): Promise<void>;
}

export function createFileConfigStore(logger: Logger, directory?: string): ConfigStore {
  const dir = directory ?? resolveAppPaths().config;
  const path = join(dir, 'config.json');

  return {
    path,
    async read(): Promise<RawConfig> {
      const raw = await readJson<RawConfig>(path, (error) => {
        logger.error('Configuration file is not valid JSON; ignoring it for this run.', {
          path,
          error,
        });
      });
      if (raw === undefined) return {};
      if (typeof raw !== 'object' || Array.isArray(raw)) {
        logger.error('Configuration file does not contain a JSON object; ignoring it.', { path });
        return {};
      }
      return raw;
    },
    async write(raw: RawConfig): Promise<void> {
      await writeJsonAtomic(path, raw, { mode: 0o600 });
    },
    async clear(): Promise<void> {
      await removeFile(path);
    },
  };
}

/** In-memory store for tests and for `--no-config` runs. */
export function createMemoryConfigStore(initial: RawConfig = {}): ConfigStore {
  let state: RawConfig = structuredClone(initial);
  return {
    path: '<memory>',
    read: async () => structuredClone(state),
    write: async (raw) => {
      state = structuredClone(raw);
    },
    clear: async () => {
      state = {};
    },
  };
}

/**
 * Validate a raw document into a full config.
 *
 * On failure the error lists every offending path with the reason, because "one
 * bad key rejects the whole file" is only acceptable if you say which key.
 */
export function parseConfig(raw: RawConfig): AresConfig {
  const result = configSchema.safeParse(raw);
  if (result.success) return result.data;
  throw new AresError('Configuration is invalid.', {
    code: 'CONFIG_INVALID',
    hint: `${formatIssues(result.error)}\n\nFix with \`ares config set <key> <value>\`, or reset with \`ares config reset\`.`,
    context: { issues: result.error.issues.length },
  });
}

/**
 * Validate, but recover instead of failing.
 *
 * Used at startup: a single stale or malformed key should not make the CLI
 * unusable. Offending keys are dropped, reported, and defaults applied.
 */
export function parseConfigLenient(
  raw: RawConfig,
  logger: Logger,
): { config: AresConfig; dropped: readonly string[] } {
  const first = configSchema.safeParse(raw);
  if (first.success) return { config: first.data, dropped: [] };

  const dropped: string[] = [];
  const cleaned = structuredClone(raw);
  for (const issue of first.error.issues) {
    if (issue.path.length === 0) continue;
    const path = issue.path.map(String);
    if (deletePath(cleaned, path)) dropped.push(path.join('.'));
  }

  const second = configSchema.safeParse(cleaned);
  if (second.success) {
    logger.warn('Dropped invalid configuration keys and applied defaults.', { dropped });
    return { config: second.data, dropped };
  }

  // Still broken after pruning (e.g. a wholly non-object `mcpServers`). Fall
  // back to defaults rather than refusing to start.
  logger.error('Configuration could not be repaired; running with defaults.', {
    issues: formatIssues(second.error),
  });
  return { config: configSchema.parse({}), dropped: [...dropped, '(all)'] };
}

function deletePath(target: Record<string, unknown>, path: readonly string[]): boolean {
  if (path.length === 0) return false;
  const [head, ...rest] = path as [string, ...string[]];
  if (!(head in target)) return false;
  if (rest.length === 0) {
    delete target[head];
    return true;
  }
  const next = target[head];
  if (typeof next !== 'object' || next === null) {
    delete target[head];
    return true;
  }
  return deletePath(next as Record<string, unknown>, rest);
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 12)
    .map((issue) => `  • ${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`)
    .join('\n');
}
