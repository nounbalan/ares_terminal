import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isNotFound } from '../../kernel/fs-atomic.js';
import type { Logger } from '../../kernel/logger.js';

/**
 * Undo journal for agent file writes.
 *
 * The previous implementation was a module-level `const undoStack: FileChange[]`
 * — process-global mutable state that every tool imported directly. Problems it
 * caused, all fixed here:
 *
 * - **Unbounded memory.** It stored the *entire previous contents* of every
 *   written file in memory, capped only at 50 entries. Fifty rewrites of a 5 MB
 *   file meant 250 MB resident. Snapshots above `MAX_SNAPSHOT_BYTES` are now
 *   spilled to a temp file on disk.
 * - **No grouping.** One agent turn writing 12 files needed 12 Ctrl+Z presses,
 *   with no indication of how many remained. Undo is now transactional per turn.
 * - **Untestable.** Global state leaked between tests and between sessions.
 * - **Silent failure.** `undoLastChange` called `unlink`/`writeFile` with no
 *   error handling, so an undo onto a now-read-only file threw a raw
 *   `EACCES` into the React input handler.
 */

const MAX_SNAPSHOT_BYTES = 256 * 1024;
const MAX_ENTRIES = 200;

interface Snapshot {
  readonly path: string;
  /** Inline contents, or `undefined` when spilled or when the file was new. */
  readonly inline?: string;
  /** Temp file holding the previous contents when too large to keep inline. */
  readonly spillPath?: string;
  /** True when the file did not exist before the write. */
  readonly created: boolean;
}

interface Transaction {
  readonly id: number;
  readonly label: string;
  readonly snapshots: Snapshot[];
}

export interface UndoResult {
  readonly label: string;
  readonly restored: readonly string[];
  readonly deleted: readonly string[];
  readonly failed: readonly { path: string; reason: string }[];
}

export class ChangeJournal {
  #transactions: Transaction[] = [];
  #open: Transaction | undefined;
  #nextId = 1;

  constructor(
    private readonly logger: Logger,
    private readonly spillDir: string,
  ) {}

  /** Begin grouping subsequent writes. Idempotent per turn. */
  begin(label: string): void {
    if (this.#open) return;
    this.#open = { id: this.#nextId++, label, snapshots: [] };
  }

  /** Close the current group, discarding it if nothing was written. */
  commit(): void {
    const open = this.#open;
    this.#open = undefined;
    if (!open || open.snapshots.length === 0) return;
    this.#transactions.push(open);
    while (this.#transactions.length > MAX_ENTRIES) {
      const evicted = this.#transactions.shift();
      if (evicted) void this.#discard(evicted);
    }
  }

  /**
   * Record a file's state before it is modified.
   *
   * Called by write/edit/append immediately before writing. A recording failure
   * is logged but never blocks the write — losing undo for one file is far
   * better than refusing to do the work the user asked for.
   */
  async record(path: string): Promise<void> {
    const target = this.#open ?? this.#implicit();
    try {
      const contents = await readFile(path, 'utf8');
      if (contents.length <= MAX_SNAPSHOT_BYTES) {
        target.snapshots.push({ path, inline: contents, created: false });
        return;
      }
      const spillPath = await this.#spill(path, contents);
      target.snapshots.push(
        spillPath !== undefined
          ? { path, spillPath, created: false }
          : // Spill failed: record that the file existed so undo at least warns
            // instead of deleting a file it cannot restore.
            { path, created: false },
      );
    } catch (error) {
      if (isNotFound(error)) {
        target.snapshots.push({ path, created: true });
        return;
      }
      this.logger.debug('Could not snapshot file for undo.', { path, error });
    }
  }

  get depth(): number {
    return this.#transactions.length;
  }

  get nextLabel(): string | undefined {
    return this.#transactions[this.#transactions.length - 1]?.label;
  }

  /** Revert the most recent group. Returns `undefined` when there is nothing to undo. */
  async undo(): Promise<UndoResult | undefined> {
    const transaction = this.#transactions.pop();
    if (!transaction) return undefined;

    const restored: string[] = [];
    const deleted: string[] = [];
    const failed: { path: string; reason: string }[] = [];

    // Reverse order so a file written twice in one turn ends at its oldest state.
    for (const snapshot of [...transaction.snapshots].reverse()) {
      try {
        if (snapshot.created) {
          await rm(snapshot.path, { force: true });
          deleted.push(snapshot.path);
          continue;
        }
        const contents = await this.#readSnapshot(snapshot);
        if (contents === undefined) {
          failed.push({ path: snapshot.path, reason: 'the saved copy is no longer available' });
          continue;
        }
        await mkdir(dirname(snapshot.path), { recursive: true });
        await writeFile(snapshot.path, contents, 'utf8');
        restored.push(snapshot.path);
      } catch (error) {
        failed.push({
          path: snapshot.path,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await this.#discard(transaction);
    return { label: transaction.label, restored, deleted, failed };
  }

  /** Delete spill files. Called on shutdown. */
  async dispose(): Promise<void> {
    const all = [...this.#transactions, ...(this.#open ? [this.#open] : [])];
    this.#transactions = [];
    this.#open = undefined;
    await Promise.all(all.map((transaction) => this.#discard(transaction)));
  }

  /** A write outside an explicit turn still gets its own undoable group. */
  #implicit(): Transaction {
    const transaction: Transaction = { id: this.#nextId++, label: 'file change', snapshots: [] };
    this.#transactions.push(transaction);
    return transaction;
  }

  async #spill(path: string, contents: string): Promise<string | undefined> {
    try {
      await mkdir(this.spillDir, { recursive: true, mode: 0o700 });
      const spillPath = `${this.spillDir}/undo-${this.#nextId}-${Date.now()}-${hash(path)}.bak`;
      await writeFile(spillPath, contents, { encoding: 'utf8', mode: 0o600 });
      return spillPath;
    } catch (error) {
      this.logger.debug('Could not spill undo snapshot to disk.', { path, error });
      return undefined;
    }
  }

  async #readSnapshot(snapshot: Snapshot): Promise<string | undefined> {
    if (snapshot.inline !== undefined) return snapshot.inline;
    if (snapshot.spillPath === undefined) return undefined;
    try {
      return await readFile(snapshot.spillPath, 'utf8');
    } catch {
      return undefined;
    }
  }

  async #discard(transaction: Transaction): Promise<void> {
    await Promise.all(
      transaction.snapshots
        .map((snapshot) => snapshot.spillPath)
        .filter((path): path is string => path !== undefined)
        .map((path) => rm(path, { force: true }).catch(() => {})),
    );
  }
}

function hash(value: string): string {
  let accumulator = 0;
  for (let index = 0; index < value.length; index++) {
    accumulator = (accumulator * 31 + value.charCodeAt(index)) | 0;
  }
  return Math.abs(accumulator).toString(36);
}
