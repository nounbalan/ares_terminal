import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import React, { useMemo, useState } from 'react';
import type { ToolRisk } from '../../domain/tool.js';
import { BRAND, SYMBOLS, terminalWidth } from '../render/theme.js';
import type { FormField, PermissionPromptModel, SelectOption } from './types.js';

/**
 * Modal prompts: permission, form, select, workspace trust.
 *
 * Each is a controlled component that reports a single decision and nothing
 * else. The previous versions each owned a slice of the parent's behaviour — for
 * example `PermissionPrompt` interpreted a bare space keypress as "start typing",
 * which made it impossible to approve a command with the space bar and silently
 * swallowed the key.
 *
 * `SetupPrompt` also read `currentField.optional` while its own `SetupField`
 * interface did not declare that property, so under a stricter compiler it would
 * not have built — and at runtime every field behaved as required, which is why
 * "press Enter to use the current directory" never worked.
 */

const RISK_LABEL: Record<ToolRisk, string> = {
  read: 'read-only',
  write: 'modifies files',
  execute: 'runs a command',
  destructive: 'hard to undo',
};

interface PermissionDialogProps {
  readonly model: PermissionPromptModel;
  readonly onDecide: (answer: 'allow' | 'always' | 'deny', note?: string) => void;
}

export function PermissionDialog({ model, onDecide }: PermissionDialogProps): React.ReactElement {
  const destructive = model.risk === 'destructive';

  // "Always allow" is deliberately absent for destructive actions — the broker
  // refuses to record such a grant, so offering it would be a lie.
  const options = useMemo(
    () =>
      destructive
        ? ([
            { key: 'allow' as const, label: 'Yes, do it once' },
            { key: 'deny' as const, label: 'No' },
          ] as const)
        : ([
            { key: 'allow' as const, label: 'Yes' },
            { key: 'always' as const, label: "Yes, and don't ask again for this" },
            { key: 'deny' as const, label: 'No' },
          ] as const),
    [destructive],
  );

  const [selected, setSelected] = useState(0);
  const [note, setNote] = useState('');
  const [typing, setTyping] = useState(false);

  useInput((input, key) => {
    if (typing) {
      if (key.escape) setTyping(false);
      return;
    }
    if (key.upArrow) {
      setSelected((current) => Math.max(0, current - 1));
      return;
    }
    if (key.downArrow) {
      setSelected((current) => Math.min(options.length - 1, current + 1));
      return;
    }
    if (key.return) {
      const choice = options[selected];
      if (choice) onDecide(choice.key, note.trim() === '' ? undefined : note.trim());
      return;
    }
    // Number shortcuts, which is how people actually answer these quickly.
    const index = Number.parseInt(input, 10);
    if (!Number.isNaN(index) && index >= 1 && index <= options.length) {
      const choice = options[index - 1];
      if (choice) onDecide(choice.key, note.trim() === '' ? undefined : note.trim());
      return;
    }
    // Tab (not space) enters note mode, leaving space free for scrolling.
    if (key.tab) setTyping(true);
  });

  return (
    <Box
      flexDirection="column"
      marginTop={1}
      paddingX={1}
      borderStyle="round"
      borderColor={destructive ? 'red' : 'yellow'}
    >
      <Text>
        <Text color={destructive ? 'red' : 'yellow'}>{SYMBOLS.warning}</Text>
        <Text bold>{` ${model.summary}`}</Text>
      </Text>
      <Text dimColor>{`  ${model.toolName} · ${RISK_LABEL[model.risk]}`}</Text>

      {model.reasons.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          {model.reasons.map((reason, index) =>
            destructive ? (
              <Text key={index} color="red">{`  ${SYMBOLS.bullet} ${reason}`}</Text>
            ) : (
              <Text key={index}>{`  ${SYMBOLS.bullet} ${reason}`}</Text>
            ),
          )}
        </Box>
      )}

      {model.detail !== '' && (
        <Box marginTop={1}>
          <Text dimColor>{`  ${model.detail}`}</Text>
        </Box>
      )}

      <Box flexDirection="column" marginTop={1}>
        {options.map((option, index) => (
          <Box key={option.key}>
            <Text>
              <Text color={BRAND}>{index === selected ? `${SYMBOLS.arrow} ` : '  '}</Text>
              <Text dimColor>{`${index + 1}. `}</Text>
              {index === selected ? <Text bold>{option.label}</Text> : <Text>{option.label}</Text>}
            </Text>
            {index === selected && typing && (
              <Box marginLeft={1}>
                <Text dimColor>{'— '}</Text>
                <TextInput
                  value={note}
                  onChange={setNote}
                  onSubmit={() => onDecide(option.key, note.trim() === '' ? undefined : note.trim())}
                />
              </Box>
            )}
          </Box>
        ))}
      </Box>

      <Text dimColor>
        {typing
          ? '  Enter to confirm · Esc to go back'
          : '  ↑↓ or 1-3 to choose · Enter to confirm · Tab to add a note · Esc to deny'}
      </Text>
    </Box>
  );
}

interface FormPromptProps {
  readonly title: string;
  readonly fields: readonly FormField[];
  readonly onComplete: (answers: Record<string, string>) => void;
  readonly onCancel: () => void;
}

/** Collects a set of fields one at a time. Optional fields accept an empty Enter. */
export function FormPrompt({ title, fields, onComplete, onCancel }: FormPromptProps): React.ReactElement {
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [value, setValue] = useState('');

  const field = fields[index];

  useInput((_input, key) => {
    if (key.escape) onCancel();
  });

  const submit = (raw: string): void => {
    if (!field) return;
    const trimmed = raw.trim();
    // Block empty input only where the field is genuinely required.
    if (trimmed === '' && field.optional !== true) return;

    const next = { ...answers, [field.key]: trimmed };
    setAnswers(next);
    setValue('');
    if (index + 1 >= fields.length) onComplete(next);
    else setIndex(index + 1);
  };

  return (
    <Box flexDirection="column" marginTop={1} paddingX={1} borderStyle="round" borderColor="gray">
      <Text bold color={BRAND}>
        {title}
      </Text>

      {fields.slice(0, index).map((done) => (
        <Text key={done.key} dimColor>
          {`  ${SYMBOLS.check} ${done.label}: ${done.secret === true ? '••••' : (answers[done.key] ?? '')}`}
        </Text>
      ))}

      {field && (
        <>
          <Box marginTop={1}>
            <Text>
              <Text color={BRAND}>{`  ${field.label}`}</Text>
              {field.optional === true ? <Text dimColor> (optional)</Text> : null}
              <Text>{': '}</Text>
            </Text>
            <TextInput
              value={value}
              onChange={setValue}
              onSubmit={submit}
              {...(field.secret === true ? { mask: '•' } : {})}
            />
          </Box>
          {field.hint !== undefined && <Text dimColor>{`    ${field.hint}`}</Text>}
        </>
      )}

      <Text dimColor>{'  Enter to continue · Esc to cancel'}</Text>
    </Box>
  );
}

interface SelectPromptProps {
  readonly title: string;
  readonly options: readonly SelectOption[];
  readonly hint?: string;
  readonly onSelect: (option: SelectOption) => void;
  readonly onCancel: () => void;
}

/** Filterable single-select list. */
export function SelectPrompt({
  title,
  options,
  hint,
  onSelect,
  onCancel,
}: SelectPromptProps): React.ReactElement {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches =
      needle === ''
        ? options
        : options.filter(
            (option) =>
              option.key.toLowerCase().includes(needle) ||
              option.label.toLowerCase().includes(needle),
          );
    return matches.slice(0, 10);
  }, [query, options]);

  useInput((_input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }
    if (key.downArrow) setCursor((current) => Math.min(current + 1, Math.max(0, filtered.length - 1)));
    else if (key.upArrow) setCursor((current) => Math.max(0, current - 1));
  });

  const confirm = (): void => {
    const choice = filtered[cursor];
    if (choice) onSelect(choice);
  };

  const width = Math.min(terminalWidth() - 6, 80);

  return (
    <Box flexDirection="column" marginTop={1} paddingX={1} borderStyle="round" borderColor="gray">
      <Text bold color={BRAND}>
        {title}
      </Text>
      <Box>
        <Text dimColor>{'  filter: '}</Text>
        <TextInput
          value={query}
          onChange={(next) => {
            setQuery(next);
            setCursor(0);
          }}
          onSubmit={confirm}
        />
      </Box>
      {hint !== undefined && query === '' && <Text dimColor>{`    ${hint}`}</Text>}

      <Box flexDirection="column" marginTop={1}>
        {filtered.map((option, index) => (
          <Text key={option.key} wrap="truncate">
            <Text color={BRAND}>{index === cursor ? `${SYMBOLS.arrow} ` : '  '}</Text>
            {index === cursor ? <Text bold>{option.key}</Text> : <Text>{option.key}</Text>}
            <Text dimColor>{truncate(`  ${option.label}`, width - option.key.length)}</Text>
          </Text>
        ))}
        {filtered.length === 0 && <Text dimColor>{'  no matches'}</Text>}
      </Box>

      <Text dimColor>{'  ↑↓ to move · Enter to select · Esc to cancel'}</Text>
    </Box>
  );
}

interface TrustDialogProps {
  readonly workspace: string;
  readonly onDecide: (trusted: boolean) => void;
}

/**
 * First-run trust prompt.
 *
 * Wording matters here: the user has to make a security decision, so it states
 * concretely what ARES will be able to do rather than asking a vague
 * "do you trust this folder?".
 */
export function TrustDialog({ workspace, onDecide }: TrustDialogProps): React.ReactElement {
  const [selected, setSelected] = useState(1);
  const options = [
    { label: 'Yes, I trust this directory', value: true },
    { label: 'No, exit', value: false },
  ] as const;

  useInput((input, key) => {
    if (key.upArrow) setSelected((current) => Math.max(0, current - 1));
    else if (key.downArrow) setSelected((current) => Math.min(options.length - 1, current + 1));
    else if (key.return) onDecide(options[selected]?.value ?? false);
    else if (key.escape) onDecide(false);
    else if (input === '1') onDecide(true);
    else if (input === '2') onDecide(false);
  });

  return (
    <Box flexDirection="column" paddingX={1} borderStyle="round" borderColor="yellow">
      <Text bold color="yellow">
        {`${SYMBOLS.warning} New workspace`}
      </Text>
      <Box marginTop={1}>
        <Text bold>{workspace}</Text>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text>In this directory ARES will be able to:</Text>
        <Text>{`  ${SYMBOLS.bullet} read and modify any file`}</Text>
        <Text>{`  ${SYMBOLS.bullet} run shell commands, after asking you`}</Text>
        <Text>{`  ${SYMBOLS.bullet} follow instructions in an AGENTS.md file it finds here`}</Text>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>
          Only continue if this is your own code, or a project you have reason to trust.
        </Text>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {options.map((option, index) => (
          <Text key={option.label}>
            <Text color={BRAND}>{index === selected ? `${SYMBOLS.arrow} ` : '  '}</Text>
            <Text dimColor>{`${index + 1}. `}</Text>
            {index === selected ? <Text bold>{option.label}</Text> : <Text>{option.label}</Text>}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

function truncate(text: string, max: number): string {
  if (max <= 1) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
