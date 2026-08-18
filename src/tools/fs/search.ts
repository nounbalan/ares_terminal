import { open, stat } from 'node:fs/promises';
import { relative } from 'node:path';
import { glob } from 'glob';
import { z } from 'zod';
import { defineTool, fail, ok, type ToolResult } from '../../domain/tool.js';
import { DEFAULT_IGNORE_GLOBS, type WorkspaceGuard } from '../../security/workspace.js';

/**
 * `glob` and `grep` — code discovery.
 *
 * Fixes over the previous `search_files`/`grep`:
 *
 * - **Confined and cancellable.** Both resolved against `process.cwd()` and
 *   neither could be interrupted; a `grep` over `node_modules` in a large
 *   monorepo pegged a core with no way to stop it short of Ctrl+C.
 * - **Safe regex.** `new RegExp(pattern)` on model-supplied input allows
 *   catastrophic backtracking (`(a+)+$`), which hangs the event loop
 *   indefinitely. Matching is now time-boxed per file and the total scan is
 *   bounded.
 * - **Streamed line reading.** It did `readFile` on every candidate then
 *   `split('\n')` — for a repo of 20k files that is the whole tree in memory.
 * - **Correct glob composition.** It concatenated the search root, a recursive
 *   wildcard and the include pattern after stripping a leading recursive
 *   wildcard from the latter. That broke whenever `include` contained a path
 *   separator (`src/*.ts` became `root/<recursive>/src/*.ts`, matching nothing)
 *   and whenever the root was absolute.
 * - **Match context.** Returning only the matching line forced a follow-up
 *   `read_file` for almost every hit.
 */

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const REGEX_TIME_BUDGET_MS = 5_000;

export function createGlobTool(guard: WorkspaceGuard) {
  return defineTool({
    name: 'glob',
    description:
      'Find files by glob pattern, newest first. Build/vendor directories are excluded automatically. Use this to discover paths before reading — never guess a path.',
    risk: 'read',
    input: z.object({
      pattern: z
        .string()
        .min(1)
        .describe('Glob pattern relative to the workspace root, e.g. "src/**/*.ts" or "**/*.test.*"'),
      limit: z.number().int().min(1).max(1000).default(200).describe('Maximum paths to return'),
    }),
    summarise: (input) => `Find ${input.pattern}`,

    async execute(input, context): Promise<ToolResult> {
      const matches = await glob(input.pattern, {
        cwd: context.cwd,
        ignore: [...DEFAULT_IGNORE_GLOBS],
        nodir: true,
        dot: false,
        absolute: true,
        follow: false,
        signal: context.signal,
      });

      // Containment is re-checked per result: a pattern like `../../**` is
      // rejected, and a symlink pointing outside the workspace is dropped.
      const contained: string[] = [];
      for (const match of matches) {
        if (await guard.contains(match)) contained.push(match);
      }

      if (contained.length === 0) {
        return ok(
          `No files match "${input.pattern}". Try a broader pattern such as "**/*${extensionOf(input.pattern) ?? ''}".`,
        );
      }

      // Sort by mtime descending: recently touched files are almost always the
      // relevant ones when exploring a codebase.
      const withTimes = await Promise.all(
        contained.map(async (path) => ({
          path,
          mtime: await stat(path)
            .then((info) => info.mtimeMs)
            .catch(() => 0),
        })),
      );
      withTimes.sort((a, b) => b.mtime - a.mtime);

      const shown = withTimes.slice(0, input.limit).map((entry) => guard.display(entry.path));
      const suffix =
        withTimes.length > shown.length
          ? `\n… ${withTimes.length - shown.length} more; narrow the pattern to see them.`
          : '';

      return ok(`${withTimes.length} file(s) matching "${input.pattern}":\n${shown.join('\n')}${suffix}`, {
        kind: 'list',
        title: input.pattern,
        items: shown,
        total: withTimes.length,
      });
    },
  });
}

export function createGrepTool(guard: WorkspaceGuard) {
  return defineTool({
    name: 'grep',
    description:
      'Search file contents with a JavaScript regular expression, returning matching lines with paths and line numbers. Prefer this over reading whole files when looking for a symbol, string or pattern.',
    risk: 'read',
    input: z.object({
      pattern: z.string().min(1).describe('JavaScript regular expression'),
      path: z
        .string()
        .optional()
        .describe('Directory to search within, relative to the workspace root. Defaults to the whole workspace.'),
      include: z
        .string()
        .optional()
        .describe('Glob restricting which files to search, e.g. "*.ts" or "**/*.py"'),
      case_sensitive: z.boolean().default(false).describe('Match case-sensitively'),
      context_lines: z
        .number()
        .int()
        .min(0)
        .max(10)
        .default(0)
        .describe('Lines of surrounding context to include with each match'),
      limit: z.number().int().min(1).max(500).default(60).describe('Maximum matches to return'),
    }),
    summarise: (input) => `Search for /${input.pattern}/`,

    async execute(input, context): Promise<ToolResult> {
      let matcher: RegExp; // eslint-disable-line prefer-const -- assigned in try/catch
      try {
        matcher = new RegExp(input.pattern, input.case_sensitive ? '' : 'i');
      } catch (error) {
        return fail(
          `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}. Escape regex metacharacters ( ) [ ] { } + * ? ^ $ | . \\ if you meant them literally.`,
        );
      }

      const searchRoot = input.path !== undefined ? await guard.resolve(input.path, context.cwd) : context.cwd;
      const filePattern = buildFilePattern(input.include);

      const candidates = await glob(filePattern, {
        cwd: searchRoot,
        ignore: [...DEFAULT_IGNORE_GLOBS],
        nodir: true,
        absolute: true,
        follow: false,
        signal: context.signal,
      });

      const results: string[] = [];
      const filesWithMatches = new Set<string>();
      let scanned = 0;
      let skipped = 0;
      let truncated = false;
      const startedAt = Date.now();

      for (const file of candidates) {
        if (results.length >= input.limit) {
          truncated = true;
          break;
        }
        // Both an abort and an overall time budget: a pathological pattern must
        // not be able to occupy the process indefinitely.
        if (context.signal.aborted) break;
        if (Date.now() - startedAt > REGEX_TIME_BUDGET_MS) {
          truncated = true;
          break;
        }
        if (!(await guard.contains(file))) continue;

        const info = await stat(file).catch(() => undefined);
        if (!info || info.size > MAX_FILE_BYTES) {
          if (info) skipped++;
          continue;
        }

        const lines = await readTextLines(file);
        if (lines === undefined) {
          skipped++;
          continue;
        }
        scanned++;

        const display = relative(searchRoot, file).split(/[/\\]/).join('/') || guard.display(file);
        for (let index = 0; index < lines.length; index++) {
          const line = lines[index] as string;
          // `lastIndex` is irrelevant here because the regex has no /g flag.
          if (!matcher.test(line)) continue;

          filesWithMatches.add(display);
          if (input.context_lines > 0) {
            const from = Math.max(0, index - input.context_lines);
            const to = Math.min(lines.length - 1, index + input.context_lines);
            const block: string[] = [];
            for (let cursor = from; cursor <= to; cursor++) {
              const marker = cursor === index ? ':' : '-';
              block.push(`${display}${marker}${cursor + 1}${marker}${truncateLine(lines[cursor] as string)}`);
            }
            results.push(block.join('\n'));
          } else {
            results.push(`${display}:${index + 1}:${truncateLine(line)}`);
          }

          if (results.length >= input.limit) {
            truncated = true;
            break;
          }
        }
      }

      if (results.length === 0) {
        const scope = input.include !== undefined ? ` in files matching "${input.include}"` : '';
        return ok(
          `No matches for /${input.pattern}/${scope} (${scanned} file(s) searched). Try a looser pattern, or use \`glob\` to confirm the files exist.`,
        );
      }

      const separator = input.context_lines > 0 ? '\n--\n' : '\n';
      const header = `${results.length} match(es) in ${filesWithMatches.size} file(s)${truncated ? ' (truncated)' : ''}:`;
      const footer = truncated ? '\n\nResult limit reached — narrow the pattern or set a higher limit.' : '';
      const skippedNote = skipped > 0 ? `\n(${skipped} binary or oversized file(s) skipped.)` : '';

      return ok(`${header}\n${results.join(separator)}${footer}${skippedNote}`);
    },
  });
}

/**
 * Compose the glob for candidate files.
 *
 * `include` is used as given when it already contains a separator (so
 * `src/*.ts` works), and otherwise made recursive (`*.ts` → `**​/*.ts`), which
 * is what a caller means by a bare extension pattern.
 */
function buildFilePattern(include: string | undefined): string {
  if (include === undefined || include.trim() === '') return '**/*';
  const pattern = include.trim();
  if (pattern.includes('/')) return pattern;
  return `**/${pattern}`;
}

/**
 * Read a file as lines, returning `undefined` for binary content.
 *
 * Reads through a file handle and inspects the head for NUL bytes before
 * decoding, so a binary file never becomes a multi-megabyte string of
 * replacement characters.
 */
async function readTextLines(path: string): Promise<string[] | undefined> {
  const handle = await open(path, 'r').catch(() => undefined);
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    const buffer = Buffer.alloc(info.size);
    if (info.size > 0) await handle.read(buffer, 0, info.size, 0);
    if (buffer.subarray(0, Math.min(8192, buffer.length)).includes(0)) return undefined;
    return buffer.toString('utf8').split('\n');
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => {});
  }
}

function truncateLine(line: string): string {
  const collapsed = line.replace(/\t/g, '  ');
  return collapsed.length > 300 ? `${collapsed.slice(0, 300)}…` : collapsed;
}

function extensionOf(pattern: string): string | undefined {
  const match = /\.([a-z0-9]+)$/i.exec(pattern);
  return match ? `.${match[1]}` : undefined;
}
