import { Box, Text } from 'ink';
import React, { useEffect, useState } from 'react';
import type { DiffLine } from '../../domain/tool.js';
import { formatDuration } from '../../kernel/async.js';
import { renderMarkdown } from '../render/markdown.js';
import { BRAND, SYMBOLS, terminalWidth, type Palette } from '../render/theme.js';
import type { ToolEntryItem, TranscriptEntry } from './types.js';

/**
 * Transcript rendering.
 *
 * Split out of the previous monolithic `MessageList`/`App` pair. Two behavioural
 * fixes worth noting:
 *
 * - **The live region is bounded.** Ink repaints the dynamic region by moving the
 *   cursor up by the region's height. If that region grows tall and then
 *   collapses, the erase overshoots and the view jumps. Completed entries are
 *   flushed to Ink's `<Static>` by the parent; this component renders only the
 *   small live tail.
 *
 * - **Diff rows are padded to the visible width**, so the background tint fills
 *   the line — but the padding is computed from terminal width *minus the
 *   indent*, which the previous version got wrong by a constant and so wrapped
 *   every long diff line.
 */

interface TranscriptProps {
  readonly entries: readonly TranscriptEntry[];
  readonly palette: Palette;
  readonly streaming: string;
}

export function Transcript({ entries, palette, streaming }: TranscriptProps): React.ReactElement {
  return (
    <Box flexDirection="column">
      {entries.map((entry) => (
        <Entry key={entry.key} entry={entry} palette={palette} />
      ))}
      {streaming !== '' && (
        <Box paddingLeft={2}>
          <Text>{renderMarkdown(tailLines(streaming, 6), palette)}</Text>
        </Box>
      )}
    </Box>
  );
}

/** Keep the last `max` lines, so the live region cannot grow without bound. */
function tailLines(text: string, max: number): string {
  const lines = text.split('\n');
  if (lines.length <= max) return text;
  return lines.slice(lines.length - max).join('\n');
}

export function Entry({
  entry,
  palette,
}: {
  readonly entry: TranscriptEntry;
  readonly palette: Palette;
}): React.ReactElement | null {
  switch (entry.kind) {
    case 'user':
      return (
        <Box marginTop={1}>
          <Text>
            <Text bold color={BRAND}>
              {'> '}
            </Text>
            <Text bold>{entry.text ?? ''}</Text>
          </Text>
        </Box>
      );

    case 'notice':
      return (
        <Box paddingLeft={2} marginTop={1}>
          <Text dimColor italic>
            {entry.text ?? ''}
          </Text>
        </Box>
      );

    case 'error':
      return (
        <Box paddingLeft={2} marginTop={1} flexDirection="column">
          {(entry.text ?? '').split('\n').map((line, index) => (
            <Text key={index} color="red">
              {index === 0 ? `${SYMBOLS.cross} ${line}` : `  ${line}`}
            </Text>
          ))}
        </Box>
      );

    case 'tools':
      return (
        <Box flexDirection="column" paddingLeft={2}>
          {(entry.tools ?? []).map((tool) => (
            <ToolLine key={tool.id} tool={tool} palette={palette} />
          ))}
        </Box>
      );

    case 'assistant':
      if ((entry.text ?? '') === '') return null;
      return (
        <Box paddingLeft={2} marginTop={1}>
          <Text>{renderMarkdown(entry.text ?? '', palette)}</Text>
        </Box>
      );
  }
}

function ToolLine({
  tool,
  palette,
}: {
  readonly tool: ToolEntryItem;
  readonly palette: Palette;
}): React.ReactElement {
  const [frame, setFrame] = useState(0);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (tool.status !== 'running') return undefined;
    const timer = setInterval(() => {
      setFrame((current) => (current + 1) % SYMBOLS.spinner.length);
      setElapsed(Date.now() - tool.startedAt);
    }, 120);
    return () => clearInterval(timer);
  }, [tool.status, tool.startedAt]);

  if (tool.status === 'running') {
    return (
      <Text>
        <Text color={BRAND}>{SYMBOLS.spinner[frame]}</Text>
        {` ${tool.summary}`}
        {elapsed > 1500 ? <Text dimColor>{` (${formatDuration(elapsed)})`}</Text> : null}
      </Text>
    );
  }

  const icon = tool.status === 'ok' ? palette.success(SYMBOLS.check) : palette.error(SYMBOLS.cross);
  const timing =
    tool.durationMs !== undefined && tool.durationMs > 400 ? ` ${formatDuration(tool.durationMs)}` : '';

  return (
    <Box flexDirection="column">
      <Text>
        {icon} {tool.status === 'ok' ? <Text>{tool.summary}</Text> : <Text color="red">{tool.summary}</Text>}
        {timing !== '' ? <Text dimColor>{timing}</Text> : null}
        {tool.fromCache === true ? <Text dimColor> (cached)</Text> : null}
      </Text>
      {tool.diff && <DiffView diff={tool.diff} />}
      {tool.output && <CommandOutput output={tool.output} />}
    </Box>
  );
}

const DIFF_ADD_BG = '#0f2f18';
const DIFF_ADD_FG = '#8de89b';
const DIFF_DEL_BG = '#3a1418';
const DIFF_DEL_FG = '#ffa6a0';
const DIFF_INDENT = 5;

function DiffView({
  diff,
}: {
  readonly diff: NonNullable<ToolEntryItem['diff']>;
}): React.ReactElement {
  const summary = diff.created
    ? `created, ${diff.added} line${diff.added === 1 ? '' : 's'}`
    : `+${diff.added} -${diff.removed}`;
  const width = Math.max(20, terminalWidth() - DIFF_INDENT - 2);

  return (
    <Box flexDirection="column" paddingLeft={2}>
      <Text dimColor>{`⎿ ${diff.path} (${summary})`}</Text>
      {diff.hunks.length > 0 && (
        <Box flexDirection="column" paddingLeft={1}>
          {diff.hunks.map((line, index) => (
            <DiffRow key={index} line={line} width={width} />
          ))}
        </Box>
      )}
    </Box>
  );
}

function DiffRow({ line, width }: { readonly line: DiffLine; readonly width: number }): React.ReactElement {
  const number = String(line.lineNumber).padStart(4, ' ');
  const sign = line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' ';
  // Tabs would break the fixed-width padding the background tint relies on.
  const raw = `${number} ${sign} ${line.text.replace(/\t/g, '  ')}`;
  // Truncate before padding so a long line never wraps and tears the tint
  // across two terminal rows.
  const clipped = raw.length > width ? `${raw.slice(0, width - 1)}…` : raw.padEnd(width, ' ');

  if (line.kind === 'context') return <Text dimColor>{clipped}</Text>;

  const add = line.kind === 'add';
  return (
    <Text backgroundColor={add ? DIFF_ADD_BG : DIFF_DEL_BG} color={add ? DIFF_ADD_FG : DIFF_DEL_FG}>
      {clipped}
    </Text>
  );
}

const COLLAPSED_OUTPUT_LINES = 6;

function CommandOutput({
  output,
}: {
  readonly output: NonNullable<ToolEntryItem['output']>;
}): React.ReactElement | null {
  const lines = output.text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) return null;

  const shown = lines.slice(0, COLLAPSED_OUTPUT_LINES);
  const hidden = lines.length - shown.length;

  return (
    <Box flexDirection="column" paddingLeft={2}>
      {shown.map((line, index) => (
        <Text key={index} dimColor>
          {index === 0 ? `⎿ ${line}` : `  ${line}`}
        </Text>
      ))}
      {hidden > 0 && <Text dimColor>{`  … ${hidden} more line${hidden === 1 ? '' : 's'}`}</Text>}
      {output.truncated && <Text dimColor>{'  (output was truncated)'}</Text>}
    </Box>
  );
}
