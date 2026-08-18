import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { defineTool, fail, ok, type ToolResult } from '../../domain/tool.js';
import { isNotFound } from '../../kernel/fs-atomic.js';
import { scanForSecrets } from '../../security/secret-scan.js';
import { diffLines } from './diff.js';
import type { WriteToolDeps } from './write-file.js';

/**
 * `edit_file` — exact-string replacement.
 *
 * Fixes over the previous version:
 *  - **Workspace confinement** (it resolved against `process.cwd()`).
 *  - **Whitespace diagnostics.** When `old_string` isn't found, the previous
 *    error was "It must match exactly, including whitespace and indentation",
 *    which the model reliably responded to by guessing again. This detects the
 *    common causes — indentation-only mismatch, CRLF vs LF, trailing whitespace,
 *    tab/space confusion — and says which one, so the retry succeeds.
 *  - **Line-ending preservation.** A CRLF file edited with LF content used to
 *    end up with mixed endings, showing the whole file as modified in git.
 *  - **No-op detection.** `replace_all` where the replacement equals the
 *    original text is reported as a no-op rather than a successful edit.
 */

export function createEditFileTool(deps: WriteToolDeps) {
  return defineTool({
    name: 'edit_file',
    description:
      'Replace an exact string in an existing file. `old_string` must match the file byte-for-byte including indentation, and must be unique unless `replace_all` is set. Include a few surrounding lines to make it unique. This is the preferred way to change existing code — it keeps diffs minimal.',
    risk: 'write',
    input: z.object({
      path: z.string().min(1).describe('Path to the existing file'),
      old_string: z.string().min(1).describe('Exact text to replace, including indentation'),
      new_string: z.string().describe('Replacement text'),
      replace_all: z
        .boolean()
        .default(false)
        .describe('Replace every occurrence instead of requiring a unique match'),
    }),
    summarise: (input) => `Edit ${input.path}`,
    escalate: (input) =>
      deps.warnOnSecretWrite && scanForSecrets(input.new_string, input.path).length > 0
        ? 'destructive'
        : undefined,

    async execute(input, context): Promise<ToolResult> {
      if (input.old_string === input.new_string) {
        return fail('old_string and new_string are identical — there is nothing to change.');
      }

      const absolute = await deps.guard.resolve(input.path, context.cwd);
      const display = deps.guard.display(absolute);

      let original: string;
      try {
        original = await readFile(absolute, 'utf8');
      } catch (error) {
        if (isNotFound(error)) {
          return fail(`File not found: ${display}. Use \`write_file\` to create a new file.`);
        }
        if ((error as { code?: string }).code === 'EISDIR') {
          return fail(`${display} is a directory.`);
        }
        throw error;
      }

      // Work in LF internally, restore the file's original convention on write.
      const usesCrlf = /\r\n/.test(original);
      const normalised = usesCrlf ? original.replace(/\r\n/g, '\n') : original;
      const needle = input.old_string.replace(/\r\n/g, '\n');
      const replacement = input.new_string.replace(/\r\n/g, '\n');

      const occurrences = countOccurrences(normalised, needle);

      if (occurrences === 0) {
        return fail(diagnoseMiss(normalised, needle, display));
      }
      if (occurrences > 1 && !input.replace_all) {
        return fail(
          `old_string occurs ${occurrences} times in ${display}. Add surrounding context to make it unique, or set replace_all: true to change all ${occurrences}.`,
        );
      }

      const updated = input.replace_all
        ? normalised.split(needle).join(replacement)
        : replaceFirst(normalised, needle, replacement);

      if (updated === normalised) {
        return fail(`The replacement produced no change in ${display}.`);
      }

      await deps.journal.record(absolute);
      await writeFile(absolute, usesCrlf ? updated.replace(/\n/g, '\r\n') : updated, 'utf8');

      const diff = diffLines(normalised, updated);
      const secrets = deps.warnOnSecretWrite ? scanForSecrets(replacement, input.path) : [];
      const warning =
        secrets.length > 0
          ? `\nWARNING: the replacement looks like it contains a credential (${secrets
              .map((secret) => secret.kind)
              .join(', ')}). Do not commit real secrets.`
          : '';

      const count = input.replace_all && occurrences > 1 ? ` (${occurrences} occurrences)` : '';
      return ok(`Edited ${display}${count}: +${diff.added} -${diff.removed}.${warning}`, {
        kind: 'diff',
        path: absolute,
        created: false,
        added: diff.added,
        removed: diff.removed,
        hunks: diff.lines,
      });
    },
  });
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count++;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/** Literal single replacement — `String.replace` would interpret `$&` in the replacement. */
function replaceFirst(haystack: string, needle: string, replacement: string): string {
  const index = haystack.indexOf(needle);
  if (index === -1) return haystack;
  return haystack.slice(0, index) + replacement + haystack.slice(index + needle.length);
}

/**
 * Explain *why* an exact match failed.
 *
 * This is the highest-value error message in the whole tool set: a failed
 * `edit_file` otherwise sends the agent into a read-guess-retry loop that burns
 * several iterations of budget for a change it already knows how to make.
 */
function diagnoseMiss(content: string, needle: string, display: string): string {
  const base = `old_string was not found in ${display}.`;

  if (needle.includes('\r')) {
    return `${base} It contains carriage returns but the file uses LF endings. Send the text with plain \\n line breaks.`;
  }

  // Whitespace-insensitive match ⇒ indentation is the problem, so show the truth.
  const flatten = (text: string): string => text.replace(/[ \t]+/g, ' ').replace(/[ \t]+$/gm, '');
  const flatNeedle = flatten(needle);
  if (flatNeedle !== needle && content.includes(flatNeedle)) {
    return `${base} The text matches except for indentation. Read the file again and copy the exact leading whitespace — the file appears to use different spacing than you sent.`;
  }
  if (flatten(content).includes(flatNeedle)) {
    const actual = findActualIndentation(content, needle);
    return `${base} The text matches apart from whitespace.${
      actual !== undefined ? ` The file indents that region with ${actual}.` : ''
    } Re-read the file and copy the region verbatim.`;
  }

  // A trailing-newline mismatch is common when the model copies a whole block.
  const trimmed = needle.replace(/\n+$/, '');
  if (trimmed !== needle && content.includes(trimmed)) {
    return `${base} It matches if the trailing newline(s) are removed. Drop the trailing blank line from old_string.`;
  }

  // Report the longest prefix that does match, which localises the divergence.
  const prefix = longestMatchingPrefix(content, needle);
  if (prefix >= 20) {
    const line = lineOf(content, content.indexOf(needle.slice(0, prefix)));
    return `${base} The first ${prefix} characters match (around line ${line}), then it diverges. Re-read that region and copy it exactly.`;
  }

  const firstLine = needle.split('\n')[0]?.trim() ?? '';
  const hint =
    firstLine.length > 3 && content.includes(firstLine)
      ? ` The line \`${truncate(firstLine, 60)}\` does exist, so the surrounding lines differ from what you sent.`
      : ' None of that text appears in the file. Read it first with `read_file`.';
  return `${base}${hint}`;
}

function findActualIndentation(content: string, needle: string): string | undefined {
  const firstLine = needle.split('\n').find((line) => line.trim() !== '');
  if (firstLine === undefined) return undefined;
  const target = firstLine.trim();
  for (const line of content.split('\n')) {
    if (line.trim() !== target) continue;
    const indent = line.slice(0, line.length - line.trimStart().length);
    if (indent === '') return 'no leading whitespace';
    const tabs = (indent.match(/\t/g) ?? []).length;
    const spaces = (indent.match(/ /g) ?? []).length;
    if (tabs > 0 && spaces === 0) return `${tabs} tab(s)`;
    if (spaces > 0 && tabs === 0) return `${spaces} space(s)`;
    return `${tabs} tab(s) and ${spaces} space(s)`;
  }
  return undefined;
}

function longestMatchingPrefix(content: string, needle: string): number {
  let best = 0;
  // Binary search on prefix length: the longest matching prefix is monotone.
  let low = 1;
  let high = needle.length;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (content.includes(needle.slice(0, middle))) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

function lineOf(content: string, index: number): number {
  if (index < 0) return 1;
  let line = 1;
  for (let position = 0; position < index; position++) {
    if (content[position] === '\n') line++;
  }
  return line;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
