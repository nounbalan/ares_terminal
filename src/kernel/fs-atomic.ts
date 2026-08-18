import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Atomic, permission-aware JSON persistence.
 *
 * Every write goes to a sibling temp file and is then `rename`d over the target,
 * so a crash mid-write can never leave a truncated config or session file.
 * `mode: 0o600` is applied to files that may hold credentials — the previous
 * implementation used `conf` and `writeFileSync` with default permissions,
 * leaving PATs world-readable on multi-user machines.
 */

export interface WriteOptions {
  /** File mode. Use 0o600 for anything that can contain secrets. */
  readonly mode?: number;
}

export async function ensureDir(path: string, mode = 0o700): Promise<void> {
  await mkdir(path, { recursive: true, mode });
}

export async function writeFileAtomic(
  path: string,
  contents: string,
  options: WriteOptions = {},
): Promise<void> {
  const mode = options.mode ?? 0o600;
  const dir = dirname(path);
  await ensureDir(dir, mode === 0o600 ? 0o700 : 0o755);

  const temp = join(dir, `.${randomBytes(8).toString('hex')}.tmp`);
  try {
    await writeFile(temp, contents, { encoding: 'utf8', mode });
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {
      /* best effort cleanup */
    });
    throw error;
  }
}

export async function writeJsonAtomic(
  path: string,
  value: unknown,
  options: WriteOptions = {},
): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, options);
}

/**
 * Read and parse JSON. Returns `undefined` for a missing file, and throws only
 * for genuine I/O errors. Corrupt JSON is surfaced via `onCorrupt` so callers
 * can decide between "reset to defaults" and "refuse to start".
 */
export async function readJson<T>(
  path: string,
  onCorrupt?: (error: unknown) => void,
): Promise<T | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    onCorrupt?.(error);
    return undefined;
  }
}

export function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT';
}

export async function removeFile(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}
