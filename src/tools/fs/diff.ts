import type { DiffLine } from '../../domain/tool.js';

/**
 * Line diff via longest common subsequence.
 *
 * The previous implementation compared `oldLines[i]` against `newLines[i]` at
 * the same index, so inserting a single line at the top of a file reported every
 * subsequent line as both removed and added. Users saw "added 400 lines, removed
 * 399 lines" for a one-line change, which made the diff view useless precisely
 * when reviewing an agent's edit matters most.
 *
 * Implementation notes:
 *  - Common prefix/suffix are stripped first. For the typical edit (a few lines
 *    changed in a large file) this reduces the LCS input to a handful of lines,
 *    so the O(n·m) table is tiny in practice.
 *  - Above `MAX_LCS_CELLS` the algorithm degrades to a block replacement rather
 *    than allocating gigabytes. Honest and bounded beats precise and OOM.
 */

const MAX_LCS_CELLS = 4_000_000; // ~2000×2000 changed lines

export interface DiffSummary {
  readonly added: number;
  readonly removed: number;
  /** Change hunks with surrounding context, capped for display. */
  readonly lines: readonly DiffLine[];
  /** True when `lines` omits some hunks. */
  readonly truncated: boolean;
}

export interface DiffOptions {
  /** Context lines around each hunk. */
  readonly context?: number;
  /** Maximum emitted lines. */
  readonly maxLines?: number;
}

export function diffLines(before: string, after: string, options: DiffOptions = {}): DiffSummary {
  const context = options.context ?? 2;
  const maxLines = options.maxLines ?? 60;

  const oldLines = splitLines(before);
  const newLines = splitLines(after);

  const operations = computeOperations(oldLines, newLines);

  let added = 0;
  let removed = 0;
  for (const operation of operations) {
    if (operation.kind === 'add') added++;
    else if (operation.kind === 'remove') removed++;
  }

  const { lines, truncated } = selectHunks(operations, context, maxLines);
  return { added, removed, lines, truncated };
}

/** Split into lines without inventing a trailing empty line for `""`. */
function splitLines(text: string): string[] {
  if (text === '') return [];
  return text.split('\n');
}

type Operation = DiffLine;

function computeOperations(oldLines: readonly string[], newLines: readonly string[]): Operation[] {
  // ── Strip common prefix ─────────────────────────────────────────────────
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  // ── Strip common suffix ─────────────────────────────────────────────────
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);

  const operations: Operation[] = [];

  for (let index = 0; index < prefix; index++) {
    operations.push({ kind: 'context', lineNumber: index + 1, text: oldLines[index] as string });
  }

  operations.push(...diffMiddle(oldMiddle, newMiddle, prefix));

  for (let index = 0; index < suffix; index++) {
    const newIndex = newLines.length - suffix + index;
    operations.push({
      kind: 'context',
      lineNumber: newIndex + 1,
      text: newLines[newIndex] as string,
    });
  }

  return operations;
}

function diffMiddle(
  oldMiddle: readonly string[],
  newMiddle: readonly string[],
  offset: number,
): Operation[] {
  const operations: Operation[] = [];

  if (oldMiddle.length === 0 && newMiddle.length === 0) return operations;

  // Pure insertion or pure deletion — no table needed.
  if (oldMiddle.length === 0) {
    newMiddle.forEach((text, index) =>
      operations.push({ kind: 'add', lineNumber: offset + index + 1, text }),
    );
    return operations;
  }
  if (newMiddle.length === 0) {
    oldMiddle.forEach((text, index) =>
      operations.push({ kind: 'remove', lineNumber: offset + index + 1, text }),
    );
    return operations;
  }

  if (oldMiddle.length * newMiddle.length > MAX_LCS_CELLS) {
    oldMiddle.forEach((text, index) =>
      operations.push({ kind: 'remove', lineNumber: offset + index + 1, text }),
    );
    newMiddle.forEach((text, index) =>
      operations.push({ kind: 'add', lineNumber: offset + index + 1, text }),
    );
    return operations;
  }

  // ── LCS length table ───────────────────────────────────────────────────
  const rows = oldMiddle.length + 1;
  const columns = newMiddle.length + 1;
  const table = new Uint32Array(rows * columns);
  for (let i = oldMiddle.length - 1; i >= 0; i--) {
    for (let j = newMiddle.length - 1; j >= 0; j--) {
      table[i * columns + j] =
        oldMiddle[i] === newMiddle[j]
          ? (table[(i + 1) * columns + (j + 1)] ?? 0) + 1
          : Math.max(table[(i + 1) * columns + j] ?? 0, table[i * columns + (j + 1)] ?? 0);
    }
  }

  // ── Walk the table to emit operations ──────────────────────────────────
  let i = 0;
  let j = 0;
  while (i < oldMiddle.length && j < newMiddle.length) {
    if (oldMiddle[i] === newMiddle[j]) {
      operations.push({ kind: 'context', lineNumber: offset + j + 1, text: oldMiddle[i] as string });
      i++;
      j++;
    } else if ((table[(i + 1) * columns + j] ?? 0) >= (table[i * columns + (j + 1)] ?? 0)) {
      operations.push({ kind: 'remove', lineNumber: offset + i + 1, text: oldMiddle[i] as string });
      i++;
    } else {
      operations.push({ kind: 'add', lineNumber: offset + j + 1, text: newMiddle[j] as string });
      j++;
    }
  }
  while (i < oldMiddle.length) {
    operations.push({ kind: 'remove', lineNumber: offset + i + 1, text: oldMiddle[i] as string });
    i++;
  }
  while (j < newMiddle.length) {
    operations.push({ kind: 'add', lineNumber: offset + j + 1, text: newMiddle[j] as string });
    j++;
  }

  return operations;
}

/** Keep only changed regions plus `context` lines around each. */
function selectHunks(
  operations: readonly Operation[],
  context: number,
  maxLines: number,
): { lines: DiffLine[]; truncated: boolean } {
  const keep = new Set<number>();
  operations.forEach((operation, index) => {
    if (operation.kind === 'context') return;
    for (let offset = -context; offset <= context; offset++) {
      const target = index + offset;
      if (target >= 0 && target < operations.length) keep.add(target);
    }
  });

  const lines: DiffLine[] = [];
  let truncated = false;
  const indices = [...keep].sort((a, b) => a - b);
  for (const index of indices) {
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
    lines.push(operations[index] as DiffLine);
  }
  return { lines, truncated };
}
