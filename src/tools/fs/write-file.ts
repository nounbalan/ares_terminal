import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { defineTool, fail, ok, type ToolResult } from '../../domain/tool.js';
import { isNotFound } from '../../kernel/fs-atomic.js';
import { scanForSecrets } from '../../security/secret-scan.js';
import type { WorkspaceGuard } from '../../security/workspace.js';
import { diffLines } from './diff.js';
import type { ChangeJournal } from './journal.js';

/**
 * `write_file` and `append_file`.
 *
 * Shared behaviour, all new relative to the previous implementation:
 *  - Workspace confinement.
 *  - Undo snapshot recorded *before* the write, via the injected journal rather
 *    than a global stack.
 *  - Secret scanning on the incoming content, which escalates the tool's risk so
 *    the permission layer can warn about committing a credential.
 *  - Real LCS diffs in the result metadata.
 *  - Newline hygiene: files end with exactly one `\n`, which stops the agent
 *    producing no-op follow-up edits that only add or remove a trailing line.
 */

export interface WriteToolDeps {
  readonly guard: WorkspaceGuard;
  readonly journal: ChangeJournal;
  readonly warnOnSecretWrite: boolean;
}

export function createWriteFileTool(deps: WriteToolDeps) {
  return defineTool({
    name: 'write_file',
    description:
      'Create a file, or replace an existing file’s entire contents. Parent directories are created automatically. To change part of an existing file use `edit_file` instead — it produces a minimal diff and cannot accidentally drop unrelated code.',
    risk: 'write',
    input: z.object({
      path: z.string().min(1).describe('Path to the file, relative to the workspace root'),
      content: z.string().describe('Full contents to write'),
    }),
    summarise: (input) => `Write ${input.path}`,
    escalate: (input) =>
      deps.warnOnSecretWrite && scanForSecrets(input.content, input.path).length > 0
        ? 'destructive'
        : undefined,

    async execute(input, context): Promise<ToolResult> {
      const absolute = await deps.guard.resolve(input.path, context.cwd);
      const display = deps.guard.display(absolute);

      const existing = await readIfPresent(absolute);
      if (existing === undefined) {
        const info = await statIfPresent(absolute);
        if (info?.isDirectory() === true) {
          return fail(`${display} is a directory, not a file.`);
        }
      }

      const content = normaliseTrailingNewline(input.content);
      await deps.journal.record(absolute);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, content, 'utf8');

      const created = existing === undefined;
      const diff = diffLines(existing ?? '', content);
      const lineCount = content === '' ? 0 : content.split('\n').length;

      const secrets = deps.warnOnSecretWrite ? scanForSecrets(content, input.path) : [];
      const warning =
        secrets.length > 0
          ? `\nWARNING: this content looks like it contains ${secrets.length} credential(s) (${secrets
              .map((secret) => `${secret.kind} on line ${secret.line}`)
              .join(', ')}). Do not commit real secrets; use an environment variable or a .env file that is gitignored.`
          : '';

      const summary = created
        ? `Created ${display} (${lineCount} lines).`
        : `Updated ${display} (+${diff.added} -${diff.removed}).`;

      return ok(`${summary}${warning}`, {
        kind: 'diff',
        path: absolute,
        created,
        added: diff.added,
        removed: diff.removed,
        hunks: diff.lines,
      });
    },
  });
}

export function createAppendFileTool(deps: WriteToolDeps) {
  return defineTool({
    name: 'append_file',
    description:
      'Append content to the end of a file, creating it if absent. Use this to build a large document in sections: write the first part with `write_file`, then append the rest. This avoids output-token truncation on very long files.',
    risk: 'write',
    input: z.object({
      path: z.string().min(1).describe('Path to the file, relative to the workspace root'),
      content: z.string().describe('Content to append'),
    }),
    summarise: (input) => `Append to ${input.path}`,
    escalate: (input) =>
      deps.warnOnSecretWrite && scanForSecrets(input.content, input.path).length > 0
        ? 'destructive'
        : undefined,

    async execute(input, context): Promise<ToolResult> {
      const absolute = await deps.guard.resolve(input.path, context.cwd);
      const display = deps.guard.display(absolute);

      const existing = await readIfPresent(absolute);
      await deps.journal.record(absolute);
      await mkdir(dirname(absolute), { recursive: true });

      // Insert a separating newline only when one is actually missing, so
      // repeated appends don't accumulate blank lines.
      const separator = existing !== undefined && existing !== '' && !existing.endsWith('\n') ? '\n' : '';
      const next = normaliseTrailingNewline(`${existing ?? ''}${separator}${input.content}`);
      await writeFile(absolute, next, 'utf8');

      const appendedLines = input.content === '' ? 0 : input.content.split('\n').length;
      const total = next === '' ? 0 : next.split('\n').length;
      return ok(
        `Appended ${appendedLines} lines to ${display} (now ${total} lines).`,
        {
          kind: 'diff',
          path: absolute,
          created: existing === undefined,
          added: appendedLines,
          removed: 0,
          hunks: diffLines(existing ?? '', next).lines,
        },
      );
    },
  });
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isNotFound(error)) return undefined;
    // EISDIR and friends are surfaced by the caller after a stat.
    if ((error as { code?: string }).code === 'EISDIR') return undefined;
    throw error;
  }
}

async function statIfPresent(path: string) {
  try {
    return await stat(path);
  } catch {
    return undefined;
  }
}

/** Exactly one trailing newline for non-empty content; none for empty. */
function normaliseTrailingNewline(content: string): string {
  if (content === '') return '';
  return `${content.replace(/\n+$/, '')}\n`;
}
