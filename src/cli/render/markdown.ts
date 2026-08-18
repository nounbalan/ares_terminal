import type { Palette } from './theme.js';
import { terminalWidth } from './theme.js';

/**
 * Markdown → ANSI for the terminal.
 *
 * Rewritten from the previous renderer, which had three defects:
 *
 *  - **State was leaked between calls** via a module-level regex with the `g`
 *    flag used with `.test()`/`.exec()` in one place and `.replace()` in
 *    another, so `lastIndex` carried over and alternating lines rendered
 *    differently.
 *  - **Inline code was not protected.** It replaced inline code first, then ran
 *    the bold/italic passes over the *already-styled* result, so `**` inside a
 *    code span was consumed as emphasis and ANSI codes could be split.
 *  - **Table cell width used the styled string length**, counting ANSI escape
 *    bytes as visible columns, so any table containing bold or code was
 *    misaligned.
 *
 * The approach here: tokenise inline spans into placeholders, style the text,
 * then substitute — so styling can never nest incorrectly, and visible width is
 * always measured on stripped text.
 */

const ANSI_PATTERN = /\u001B\[[0-9;]*m/g;

export function visibleWidth(text: string): number {
  return text.replace(ANSI_PATTERN, '').length;
}

export function renderMarkdown(source: string, palette: Palette): string {
  const lines = source.split('\n');
  const output: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] as string;

    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const language = fence[1] ?? '';
      const body: string[] = [];
      index++;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index] as string)) {
        body.push(lines[index] as string);
        index++;
      }
      index++; // consume the closing fence, if present
      output.push(renderCodeBlock(body, language, palette));
      continue;
    }

    // A table is a row followed immediately by a |---|---| separator.
    if (isTableRow(line) && index + 1 < lines.length && isSeparator(lines[index + 1] as string)) {
      const rows = [line];
      index += 2;
      while (index < lines.length && isTableRow(lines[index] as string)) {
        rows.push(lines[index] as string);
        index++;
      }
      output.push(renderTable(rows, palette));
      continue;
    }

    output.push(renderBlockLine(line, palette));
    index++;
  }

  return output.join('\n');
}

function renderBlockLine(line: string, palette: Palette): string {
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) return palette.heading(renderInline(heading[2] ?? '', palette));

  const quote = /^\s*>\s?(.*)$/.exec(line);
  if (quote) return `${palette.dim('│ ')}${palette.dim(renderInline(quote[1] ?? '', palette))}`;

  if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
    return palette.dim('─'.repeat(Math.min(60, terminalWidth() - 4)));
  }

  // Bullets: preserve indentation so nesting survives.
  const bullet = /^(\s*)[*+-]\s+(.*)$/.exec(line);
  if (bullet) return `${bullet[1] ?? ''}${palette.brand('•')} ${renderInline(bullet[2] ?? '', palette)}`;

  const ordered = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
  if (ordered) {
    return `${ordered[1] ?? ''}${palette.brand(`${ordered[2]}.`)} ${renderInline(ordered[3] ?? '', palette)}`;
  }

  return renderInline(line, palette);
}

/**
 * Inline styling with placeholder protection.
 *
 * Code spans are extracted first and replaced with a sentinel that cannot appear
 * in Markdown source, so subsequent emphasis passes cannot touch their contents.
 */
function renderInline(text: string, palette: Palette): string {
  const spans: string[] = [];
  const SENTINEL = '\u0000';

  let working = text.replace(/`([^`]+)`/g, (_match, code: string) => {
    spans.push(palette.code(code));
    return `${SENTINEL}${spans.length - 1}${SENTINEL}`;
  });

  // Links: show the text, dim the target.
  working = working.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_match, label: string, href: string) => `${label} ${palette.dim(`(${href})`)}`,
  );

  working = working.replace(/\*\*([^*]+)\*\*/g, (_match, inner: string) => palette.bold(inner));
  working = working.replace(/__([^_]+)__/g, (_match, inner: string) => palette.bold(inner));
  // Italic: require a non-word boundary so `file_name_here` is not emphasised.
  working = working.replace(
    /(^|[^A-Za-z0-9_*])\*([^*\n]+)\*(?=[^A-Za-z0-9_*]|$)/g,
    (_match, lead: string, inner: string) => `${lead}\u001B[3m${inner}\u001B[23m`,
  );
  working = working.replace(/~~([^~]+)~~/g, (_match, inner: string) => palette.dim(inner));

  return working.replace(
    new RegExp(`${SENTINEL}(\\d+)${SENTINEL}`, 'g'),
    (_match, id: string) => spans[Number(id)] ?? '',
  );
}

function renderCodeBlock(body: readonly string[], language: string, palette: Palette): string {
  const width = Math.min(
    Math.max(...body.map((line) => line.length), language.length + 4),
    terminalWidth() - 6,
  );
  const top = palette.dim(`┌${'─'.repeat(Math.max(1, width))}`) + (language !== '' ? palette.dim(` ${language}`) : '');
  const bottom = palette.dim(`└${'─'.repeat(Math.max(1, width))}`);
  const lines = body.map((line) => `${palette.dim('│ ')}${palette.code(line)}`);
  return [top, ...lines, bottom].join('\n');
}

function isTableRow(line: string): boolean {
  return line.includes('|') && !isSeparator(line);
}

function isSeparator(line: string): boolean {
  const trimmed = line.trim();
  return trimmed !== '' && trimmed.includes('-') && trimmed.includes('|') && /^[|\-:\s]+$/.test(trimmed);
}

function splitRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function renderTable(rows: readonly string[], palette: Palette): string {
  const header = splitRow(rows[0] as string);
  const body = rows.slice(1).map(splitRow);
  const columns = header.length;

  const styledHeader = header.map((cell) => palette.bold(renderInline(cell, palette)));
  const styledBody = body.map((row) =>
    Array.from({ length: columns }, (_, column) => renderInline(row[column] ?? '', palette)),
  );

  // Width measured on *visible* characters, so ANSI escapes never shift columns.
  const widths = Array.from({ length: columns }, (_, column) => {
    let width = visibleWidth(styledHeader[column] ?? '');
    for (const row of styledBody) width = Math.max(width, visibleWidth(row[column] ?? ''));
    return width;
  });

  const pad = (cell: string, width: number): string =>
    cell + ' '.repeat(Math.max(0, width - visibleWidth(cell)));
  const rule = (left: string, mid: string, right: string): string =>
    palette.dim(left + widths.map((width) => '─'.repeat(width + 2)).join(mid) + right);
  const renderRow = (cells: readonly string[]): string =>
    palette.dim('│ ') +
    cells.map((cell, column) => pad(cell, widths[column] ?? 0)).join(palette.dim(' │ ')) +
    palette.dim(' │');

  return [
    rule('┌', '┬', '┐'),
    renderRow(styledHeader),
    rule('├', '┼', '┤'),
    ...styledBody.map(renderRow),
    rule('└', '┴', '┘'),
  ].join('\n');
}
