import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import React, { useEffect, useMemo, useState } from 'react';
import { formatDuration } from '../../kernel/async.js';
import { formatTokens } from '../../domain/usage.js';
import { BRAND, SYMBOLS, terminalWidth } from '../render/theme.js';

/**
 * The input line, plus the working indicator that replaces it while busy.
 *
 * Fixes over the previous `PromptInput`:
 *
 * - **Slash-command hints come from the live registry.** It hardcoded a
 *   15-entry array that had drifted out of sync: it advertised `/review`,
 *   `/test`, `/explain`, `/refactor`, `/doc` and `/status`, none of which
 *   existed, so selecting one produced "Unknown command".
 * - **Tab completion works on the highlighted item**, and Enter submits the
 *   highlighted completion rather than the raw text.
 * - **History.** Up/Down recall previous inputs, which a REPL needs.
 */

export interface CommandHint {
  readonly name: string;
  readonly summary: string;
}

interface ComposerProps {
  readonly busy: boolean;
  readonly status: string;
  readonly startedAt?: number;
  readonly outputTokens?: number;
  readonly commands: readonly CommandHint[];
  readonly history: readonly string[];
  readonly onSubmit: (text: string) => void;
}

export function Composer({
  busy,
  status,
  startedAt,
  outputTokens,
  commands,
  history,
  onSubmit,
}: ComposerProps): React.ReactElement {
  const [value, setValue] = useState('');
  const [cursor, setCursor] = useState(0);
  const [historyIndex, setHistoryIndex] = useState<number | undefined>(undefined);

  const suggestions = useMemo(() => {
    if (!value.startsWith('/') || value.includes(' ')) return [];
    const needle = value.slice(1).toLowerCase();
    return commands.filter((command) => command.name.startsWith(needle)).slice(0, 8);
  }, [value, commands]);

  useInput(
    (_input, key) => {
      if (suggestions.length > 0) {
        if (key.downArrow) {
          setCursor((current) => Math.min(current + 1, suggestions.length - 1));
          return;
        }
        if (key.upArrow) {
          setCursor((current) => Math.max(current - 1, 0));
          return;
        }
        if (key.tab) {
          const choice = suggestions[cursor];
          if (choice) {
            setValue(`/${choice.name} `);
            setCursor(0);
          }
          return;
        }
      }

      // Input history, only when not choosing a completion.
      if (key.upArrow && history.length > 0) {
        const next = historyIndex === undefined ? history.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(next);
        setValue(history[next] ?? '');
        return;
      }
      if (key.downArrow && historyIndex !== undefined) {
        const next = historyIndex + 1;
        if (next >= history.length) {
          setHistoryIndex(undefined);
          setValue('');
        } else {
          setHistoryIndex(next);
          setValue(history[next] ?? '');
        }
      }
    },
    { isActive: !busy },
  );

  if (busy) {
    return (
      <WorkingIndicator
        status={status}
        {...(startedAt !== undefined ? { startedAt } : {})}
        {...(outputTokens !== undefined ? { outputTokens } : {})}
      />
    );
  }

  const rule = '─'.repeat(Math.max(20, terminalWidth() - 1));

  const submit = (text: string): void => {
    // Enter with a highlighted completion accepts it rather than sending a
    // partial command that would fail to resolve.
    const choice = suggestions[cursor];
    const resolved = choice !== undefined && text.startsWith('/') && !text.includes(' ')
      ? `/${choice.name}`
      : text;
    if (resolved.trim() === '') return;
    onSubmit(resolved);
    setValue('');
    setCursor(0);
    setHistoryIndex(undefined);
  };

  return (
    <Box flexDirection="column">
      {suggestions.length > 0 && (
        <Box flexDirection="column" paddingLeft={2}>
          {suggestions.map((command, index) => (
            <Text key={command.name} wrap="truncate">
              <Text color={BRAND}>{index === cursor ? `${SYMBOLS.arrow} ` : '  '}</Text>
              {index === cursor ? (
                <Text bold>{`/${command.name}`}</Text>
              ) : (
                <Text dimColor>{`/${command.name}`}</Text>
              )}
              <Text dimColor>{`  ${command.summary}`}</Text>
            </Text>
          ))}
        </Box>
      )}
      <Text dimColor>{rule}</Text>
      <Box>
        <Text bold color={BRAND}>
          {' > '}
        </Text>
        <TextInput
          value={value}
          onChange={(next) => {
            setValue(next);
            setCursor(0);
            setHistoryIndex(undefined);
          }}
          onSubmit={submit}
        />
      </Box>
      <Text dimColor>{rule}</Text>
    </Box>
  );
}

const WORKING_WORDS = [
  'Consulting the Oracle',
  'Dusting Ancient Scrolls',
  'Borrowing Athena\'s Wisdom',
  'Following Ariadne\'s Thread',
  'Forging with Hephaestus',
  'Lighting Prometheus\' Flame',
  'Untangling the Labyrinth',
  'Decoding the Prophecy',
  'Chiseling the Details',
  'Seeking Aletheia',
  'Weaving the Threads',
  'Charting the Unknown',
  'Polishing the Marble',
  'Asking Socrates',
  'Listening to the Muses',
] as const;

const WORKING_COLOR = '#d79921';

function WorkingIndicator({
  status,
  startedAt,
  outputTokens,
}: {
  readonly status: string;
  readonly startedAt?: number;
  readonly outputTokens?: number;
}): React.ReactElement {
  const [frame, setFrame] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [wordSeed] = useState(() => Math.floor(Math.random() * WORKING_WORDS.length));

  useEffect(() => {
    const timer = setInterval(() => {
      setFrame((current) => (current + 1) % SYMBOLS.working.length);
      if (startedAt !== undefined) setElapsed(Date.now() - startedAt);
    }, 130);
    return () => clearInterval(timer);
  }, [startedAt]);

  const word = WORKING_WORDS[(wordSeed + Math.floor(elapsed / 4000)) % WORKING_WORDS.length] ?? 'Working';
  const label = status !== '' ? status : `${word}…`;
  const stats: string[] = [];
  if (elapsed > 900) stats.push(formatDuration(elapsed));
  if (outputTokens !== undefined && outputTokens > 0) stats.push(`${formatTokens(outputTokens)} tokens`);

  return (
    <Box>
      <Text color={WORKING_COLOR}>
        {`  ${SYMBOLS.working[frame]} ${label}`}
        {stats.length > 0 ? <Text dimColor>{`  (${stats.join(' · ')})`}</Text> : null}
        <Text dimColor>{'  esc to interrupt'}</Text>
      </Text>
    </Box>
  );
}
