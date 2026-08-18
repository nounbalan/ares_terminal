import { render } from 'ink';
import React from 'react';
import type { PermissionPrompter } from '../../agent/permissions.js';
import { builtinCommands } from '../../slash/builtins.js';
import { buildAgentSession, ensureWorkspaceTrusted, type AppContext } from '../bootstrap.js';
import { ChatController } from '../chat-controller.js';
import { createPalette, resolveColorEnabled } from '../render/theme.js';
import { App } from '../ui/App.js';
import { pickBedrockModel, shouldPromptModelSelection } from './model-picker.js';
import { renderTrustPrompt } from './trust-prompt.js';

/**
 * `ares chat` — the interactive session.
 *
 * Ordering matters and was wrong before: the old implementation connected every
 * configured MCP server and wrote their status to stderr *before* rendering, and
 * then rendered the trust prompt as the first Ink screen. An untrusted workspace
 * had therefore already spawned arbitrary third-party processes before the user
 * was asked whether they trusted the directory. Trust is confirmed first here.
 */
export async function chatCommand(app: AppContext): Promise<void> {
  await ensureWorkspaceTrusted(app, (workspace) => renderTrustPrompt(workspace));

  let config = await app.config.load();

  // When ARES_CODE_USE_BEDROCK=1 is set and model selection is enabled,
  // prompt the user to pick from available models before starting the session.
  if (shouldPromptModelSelection(config)) {
    const selection = await pickBedrockModel(config, app.logger);
    if (selection !== undefined) {
      await app.config.set('bedrock.model', selection.modelId);
      await app.config.set('bedrock.contextWindow', selection.contextWindow);
      await app.config.set('bedrock.promptModelSelection', false);
      config = await app.config.reload();
    }
  }

  const palette = createPalette(resolveColorEnabled(config.ui.color));
  const commands = builtinCommands();

  /**
   * The permission broker is constructed inside `buildAgentSession`, but the
   * prompter lives on the controller, which needs the session. An explicit
   * holder breaks the cycle without a temporal-dead-zone hazard.
   */
  const promptHolder: { current: PermissionPrompter | undefined } = { current: undefined };

  const session = await buildAgentSession({
    app,
    mode: 'interactive',
    prompter: async (request) =>
      (await promptHolder.current?.(request)) ?? { answer: 'deny' as const },
  });

  const controller = new ChatController(app, session, commands);
  promptHolder.current = controller.prompter;

  // MCP outcomes belong in the transcript. The previous implementation wrote them
  // to stderr immediately before Ink took over the screen, so they were never seen.
  for (const report of session.mcpReports) {
    if (report.connected) {
      controller.pushNotice(`MCP: ${report.name} connected with ${report.toolCount} tool(s).`);
    } else {
      controller.pushError(`MCP: ${report.name} did not connect — ${report.detail}`);
    }
  }
  if (!session.guard.enforced) {
    controller.pushError(
      'Workspace confinement is disabled. File tools can read and write anywhere on this machine. Re-enable it with `ares config set security.confineToWorkspace true`.',
    );
  }

  let disposed = false;
  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    promptHolder.current = undefined;
    await session.dispose();
  };

  const { waitUntilExit } = render(
    React.createElement(App, {
      controller,
      commands,
      palette,
      showBanner: config.ui.showBanner,
      toolCount: session.registry.names().length,
      onExit: () => {
        void dispose();
      },
    }),
    // Ctrl+C is handled in the app so it can dispose resources first.
    { exitOnCtrlC: false },
  );

  // A SIGINT/SIGTERM must still release MCP child processes and undo spill files.
  // The previous implementation used `process.on('beforeExit')`, which does not
  // fire on a signal, so MCP servers were routinely orphaned.
  const onSignal = (): void => {
    void dispose().finally(() => process.exit(130));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    await waitUntilExit();
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await dispose();
  }
}
