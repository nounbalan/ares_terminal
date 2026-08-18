import { open, stat } from 'node:fs/promises';
import { z } from 'zod';
import { defineTool, fail, ok, type ToolResult } from '../../domain/tool.js';
import { isNotFound } from '../../kernel/fs-atomic.js';
import type { WorkspaceGuard } from '../../security/workspace.js';

/**
 * `read_file`
 *
 * Fixes over the previous version:
 *  - **Confined to the workspace.** It did `resolve(filePath)` against
 *    `process.cwd()`, so `read_file("../../../etc/passwd")` succeeded.
 *  - **Binary detection.** It read any file as UTF-8, so asking about an image
 *    or a compiled binary injected megabytes of replacement characters into the
 *    context window.
 *  - **Size guard before reading.** It read the whole file into memory and only
 *    then sliced 2000 lines, so a 2 GB log file was loaded in full first.
 *  - **1-based line numbers in the output.** Without them the model cannot cite
 *    a location or construct a correct `edit_file` anchor, and it would guess.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_LINES = 1200;

export function createReadFileTool(guard: WorkspaceGuard) {
  return defineTool({
    name: 'read_file',
    description:
      'Read a text file from the workspace with line numbers. Returns at most 1200 lines; page through larger files with `offset`. Prefer `grep` when searching for something specific rather than reading whole files.',
    risk: 'read',
    input: z.object({
      path: z.string().min(1).describe('Path to the file, relative to the workspace root'),
      offset: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('1-based line number to start from, for paging through a large file'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20_000)
        .optional()
        .describe(`Maximum lines to return (default ${DEFAULT_MAX_LINES})`),
    }),
    summarise: (input) => `Read ${input.path}`,

    async execute(input, context): Promise<ToolResult> {
      const absolute = await guard.resolve(input.path, context.cwd);
      const display = guard.display(absolute);

      let info;
      try {
        info = await stat(absolute);
      } catch (error) {
        if (isNotFound(error)) {
          return fail(
            `File not found: ${display}. Use \`glob\` to discover the correct path — do not guess.`,
          );
        }
        throw error;
      }

      if (info.isDirectory()) {
        return fail(`${display} is a directory. Use \`glob\` with a pattern like \`${display}/**\`.`);
      }
      if (info.size === 0) return ok(`${display} is empty (0 bytes).`);
      if (info.size > MAX_BYTES) {
        return fail(
          `${display} is ${formatBytes(info.size)}, over the ${formatBytes(MAX_BYTES)} read limit. Use \`grep\` to find the relevant region, then read it with \`offset\`.`,
        );
      }

      const handle = await open(absolute, 'r');
      try {
        const buffer = Buffer.alloc(info.size);
        await handle.read(buffer, 0, info.size, 0);

        const binary = detectBinary(buffer);
        if (binary !== undefined) {
          return fail(
            `${display} appears to be a binary file (${binary}, ${formatBytes(info.size)}). Text tools cannot read it.`,
          );
        }

        const content = buffer.toString('utf8');
        const lines = content.split('\n');
        const start = (input.offset ?? 1) - 1;
        const limit = input.limit ?? DEFAULT_MAX_LINES;

        if (start >= lines.length) {
          return fail(
            `Offset ${input.offset} is past the end of ${display}, which has ${lines.length} lines.`,
          );
        }

        const end = Math.min(start + limit, lines.length);
        const width = String(end).length;
        const body = lines
          .slice(start, end)
          .map((line, index) => `${String(start + index + 1).padStart(width, ' ')}│${line}`)
          .join('\n');

        const notes: string[] = [];
        if (start > 0) notes.push(`lines 1-${start} omitted`);
        if (end < lines.length) {
          notes.push(`${lines.length - end} more lines — continue with offset: ${end + 1}`);
        }

        const header = `${display} (${lines.length} lines${notes.length > 0 ? `; ${notes.join('; ')}` : ''})`;
        return ok(`${header}\n${body}`);
      } finally {
        await handle.close();
      }
    },
  });
}

/**
 * Identify binary content.
 *
 * A NUL byte in the first 8 KB is the classic heuristic; magic-number checks
 * catch formats that happen not to have one early (some PDFs, WASM).
 */
function detectBinary(buffer: Buffer): string | undefined {
  const magic: ReadonlyArray<readonly [string, readonly number[]]> = [
    ['PNG', [0x89, 0x50, 0x4e, 0x47]],
    ['JPEG', [0xff, 0xd8, 0xff]],
    ['GIF', [0x47, 0x49, 0x46, 0x38]],
    ['PDF', [0x25, 0x50, 0x44, 0x46]],
    ['ZIP/JAR/office', [0x50, 0x4b, 0x03, 0x04]],
    ['gzip', [0x1f, 0x8b]],
    ['ELF executable', [0x7f, 0x45, 0x4c, 0x46]],
    ['WebAssembly', [0x00, 0x61, 0x73, 0x6d]],
    ['Mach-O executable', [0xcf, 0xfa, 0xed, 0xfe]],
  ];
  for (const [label, signature] of magic) {
    if (signature.every((byte, index) => buffer[index] === byte)) return label;
  }
  const window = buffer.subarray(0, Math.min(8192, buffer.length));
  return window.includes(0) ? 'contains NUL bytes' : undefined;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
