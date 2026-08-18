import { Box, Static, Text, useApp, useInput } from 'ink';
import React, { useCallback, useEffect, useState } from 'react';
import type { SlashRegistry } from '../../slash/types.js';
import type { ChatController } from '../chat-controller.js';
import type { Palette } from '../render/theme.js';
import { Composer, type CommandHint } from './Composer.js';
import { Header } from './Header.js';
import { FormPrompt, PermissionDialog, SelectPrompt } from './prompts.js';
import { StatusLine } from './StatusLine.js';
import { Entry, Transcript } from './Transcript.js';
import type { TranscriptEntry } from './types.js';

/**
 * The chat view.
 *
 * A pure projection of `ChatController.snapshot()`. All behaviour — turn
 * execution, slash dispatch, session persistence, usage accounting, prompt
 * sequencing — lives in the controller, so this file contains no business logic
 * and no async orchestration.
 *
 * Committed entries go into Ink's `<Static>`, which prints once and is never
 * repainted. That is what keeps a long multi-tool turn from flickering, and it
 * means completed output lands in the terminal's native scrollback where the
 * user can scroll and copy it.
 */

interface AppProps {
  readonly controller: ChatController;
  readonly commands: SlashRegistry;
  readonly palette: Palette;
  readonly showBanner: boolean;
  readonly toolCount: number;
  readonly onExit: () => void;
}

type StaticItem = { readonly key: 'header' } | { readonly key: string; readonly entry: TranscriptEntry };

export function App({
  controller,
  commands,
  palette,
  showBanner,
  toolCount,
  onExit,
}: AppProps): React.ReactElement {
  const { exit } = useApp();
  const [snapshot, setSnapshot] = useState(() => controller.snapshot());

  useEffect(() => controller.subscribe(() => setSnapshot(controller.snapshot())), [controller]);

  useEffect(() => {
    if (snapshot.exited) {
      onExit();
      exit();
    }
  }, [snapshot.exited, onExit, exit]);

  const hints: readonly CommandHint[] = commands
    .list()
    .map((command) => ({ name: command.name, summary: command.summary }));

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onExit();
      exit();
      return;
    }
    if (key.escape) {
      controller.interrupt();
      return;
    }
    // Ctrl+Z: undo the last group of file changes.
    if (key.ctrl && input === 'z') {
      void controller.undo();
    }
  });

  const handleSubmit = useCallback(
    (text: string) => {
      void controller.submit(text);
    },
    [controller],
  );

  const staticItems: StaticItem[] = [
    { key: 'header' },
    ...snapshot.committed.map((entry) => ({ key: entry.key, entry })),
  ];

  const pending = snapshot.pending;

  return (
    <Box flexDirection="column">
      <Static items={staticItems}>
        {(item) =>
          'entry' in item ? (
            <Entry key={item.key} entry={item.entry} palette={palette} />
          ) : (
            <Header
              key="header"
              provider={snapshot.status.provider}
              model={snapshot.status.model}
              workspace={snapshot.status.workspace}
              version={snapshot.status.version}
              showBanner={showBanner}
              mcpServers={snapshot.status.mcpServers}
              toolCount={toolCount}
            />
          )
        }
      </Static>

      <Transcript entries={snapshot.live} palette={palette} streaming={snapshot.streaming} />

      {pending?.kind === 'permission' && (
        <PermissionDialog
          model={pending.model}
          onDecide={(answer, note) => controller.answerPermission(answer, note)}
        />
      )}

      {pending?.kind === 'form' && (
        <FormPrompt
          title={pending.title}
          fields={pending.fields}
          onComplete={(answers) => controller.answerForm(answers)}
          onCancel={() => controller.cancelPrompt()}
        />
      )}

      {pending?.kind === 'select' && (
        <SelectPrompt
          title={pending.title}
          options={pending.options}
          {...(pending.hint !== undefined ? { hint: pending.hint } : {})}
          onSelect={(option) => controller.answerSelect(option)}
          onCancel={() => controller.cancelPrompt()}
        />
      )}

      {pending?.kind === 'confirm' && (
        <ConfirmPrompt question={pending.question} onDecide={(value) => controller.answerConfirm(value)} />
      )}

      {pending === undefined && (
        <Composer
          busy={snapshot.busy}
          status={snapshot.statusLabel}
          {...(snapshot.turnStartedAt !== undefined ? { startedAt: snapshot.turnStartedAt } : {})}
          commands={hints}
          history={snapshot.inputHistory}
          onSubmit={handleSubmit}
        />
      )}

      <StatusLine status={snapshot.status} />
    </Box>
  );
}

function ConfirmPrompt({
  question,
  onDecide,
}: {
  readonly question: string;
  readonly onDecide: (value: boolean) => void;
}): React.ReactElement {
  useInput((input, key) => {
    if (key.return || input.toLowerCase() === 'y') onDecide(true);
    else if (key.escape || input.toLowerCase() === 'n') onDecide(false);
  });
  return (
    <Box marginTop={1} paddingX={1} borderStyle="round" borderColor="yellow">
      <Text>
        {question}
        <Text dimColor>{'  (y/N)'}</Text>
      </Text>
    </Box>
  );
}
