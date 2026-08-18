import { Box, Text } from 'ink';
import React from 'react';
import { formatTokens } from '../../domain/usage.js';
import type { StatusModel } from './types.js';

/**
 * One-line session status.
 *
 * The context indicator is a fill bar against the *usable* budget, so 90% really
 * means compaction is imminent. The previous status bar compared the last prompt
 * against a hardcoded 200 000 tokens regardless of the active model, so on a
 * 32k-context Ollama model it never rose above 10% right up to the point where
 * the server silently truncated the prompt.
 *
 * Cost is shown only when the active model has a published price, and an
 * asterisk marks token counts that are estimates rather than provider-reported.
 */
export function StatusLine({ status }: { readonly status: StatusModel }): React.ReactElement | null {
  const parts: string[] = [];

  const percent = Math.round(status.contextUsed * 100);
  if (percent > 0) parts.push(`context ${bar(status.contextUsed)} ${percent}%`);
  if (status.totalTokens > 0) {
    parts.push(`${formatTokens(status.totalTokens)} tokens${status.measured ? '' : '*'}`);
  }
  if (status.cost !== undefined && status.cost > 0) parts.push(`~$${status.cost.toFixed(4)}`);
  if (status.undoDepth > 0) parts.push(`${status.undoDepth} undo`);

  if (parts.length === 0) return null;

  const line = `  ${parts.join('  ·  ')}`;
  // Above 85% of the usable budget, compaction is imminent, so the line becomes
  // a warning rather than ambient detail.
  const warn = status.contextUsed >= 0.85;

  return <Box>{warn ? <Text color="yellow">{line}</Text> : <Text dimColor>{line}</Text>}</Box>;
}

function bar(fraction: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round(fraction * width)));
  return `[${'█'.repeat(filled)}${'░'.repeat(width - filled)}]`;
}
