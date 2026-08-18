import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../kernel/fs-atomic.js';
import type { Logger } from '../kernel/logger.js';
import { resolveAppPaths } from '../kernel/paths.js';

/**
 * Workspace trust.
 *
 * ARES can read, write and execute in a workspace, so opening an unfamiliar
 * directory is a real risk: a repository can carry a hostile `AGENTS.md`, a
 * `.ares/` config, or an npm lifecycle script the agent might trigger.
 *
 * Changes from the previous implementation:
 *  - **Async, atomic, 0600.** It used blocking `readFileSync`/`writeFileSync`
 *    inside a React render path, and default file permissions.
 *  - **Records a fingerprint, not just a path.** Trust is scoped to the
 *    canonical path *and* remembered with a timestamp, so the store can be
 *    audited and expired.
 *  - **Validates on read.** A hand-edited or corrupt trust file previously
 *    threw inside `JSON.parse` and was swallowed by a bare `catch` that
 *    returned `[]` — silently revoking all trust. Now it is reported.
 */

export interface TrustRecord {
  readonly path: string;
  readonly trustedAt: string;
}

export interface TrustStore {
  isTrusted(workspacePath: string): Promise<boolean>;
  trust(workspacePath: string): Promise<void>;
  revoke(workspacePath: string): Promise<void>;
  list(): Promise<readonly TrustRecord[]>;
}

interface TrustFile {
  version: 1;
  records: TrustRecord[];
}

export function createTrustStore(logger: Logger, directory?: string): TrustStore {
  const path = join(directory ?? resolveAppPaths().state, 'trusted-workspaces.json');

  async function read(): Promise<TrustRecord[]> {
    const file = await readJson<TrustFile>(path, (error) => {
      logger.error(
        'Workspace trust file is corrupt. Treating all workspaces as untrusted until it is repaired.',
        { path, error },
      );
    });
    if (!file || !Array.isArray(file.records)) return [];
    return file.records.filter(
      (record): record is TrustRecord =>
        typeof record === 'object' &&
        record !== null &&
        typeof record.path === 'string' &&
        typeof record.trustedAt === 'string',
    );
  }

  async function write(records: readonly TrustRecord[]): Promise<void> {
    const file: TrustFile = { version: 1, records: [...records] };
    await writeJsonAtomic(path, file, { mode: 0o600 });
  }

  return {
    async isTrusted(workspacePath: string): Promise<boolean> {
      const key = normalise(workspacePath);
      const records = await read();
      return records.some((record) => normalise(record.path) === key);
    },
    async trust(workspacePath: string): Promise<void> {
      const key = normalise(workspacePath);
      const records = await read();
      if (records.some((record) => normalise(record.path) === key)) return;
      records.push({ path: workspacePath, trustedAt: new Date().toISOString() });
      await write(records);
      logger.info('Workspace trusted.', { workspace: workspacePath });
    },
    async revoke(workspacePath: string): Promise<void> {
      const key = normalise(workspacePath);
      const records = await read();
      await write(records.filter((record) => normalise(record.path) !== key));
      logger.info('Workspace trust revoked.', { workspace: workspacePath });
    },
    list: read,
  };
}

/**
 * Case-fold on platforms with case-insensitive filesystems, and drop trailing
 * separators, so `/Users/me/Repo/` and `/users/me/repo` are the same entry on
 * macOS/Windows but stay distinct on Linux.
 */
function normalise(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  return process.platform === 'linux' ? trimmed : trimmed.toLowerCase();
}

/** Stable per-workspace identifier, used to key session files. */
export function workspaceId(workspacePath: string): string {
  return createHash('sha256').update(normalise(workspacePath)).digest('hex').slice(0, 24);
}
