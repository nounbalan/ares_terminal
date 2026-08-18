import { render } from 'ink';
import React from 'react';
import { TrustDialog } from '../ui/prompts.js';

/**
 * Render the workspace trust dialog as a standalone Ink app and resolve the
 * user's decision.
 *
 * Standalone, rather than a branch inside the chat app, because the decision has
 * to be made *before* any session resource exists — including MCP servers, which
 * the previous implementation spawned first.
 *
 * Falls back to a plain stdin prompt when there is no TTY, so `ares chat` in a
 * pipeline fails with a clear message instead of hanging on an Ink render that
 * can never receive input.
 */
export async function renderTrustPrompt(workspace: string): Promise<boolean> {
  if (process.stdin.isTTY !== true) {
    process.stderr.write(
      `ARES has not been granted access to ${workspace}.\n` +
        'Run `ares chat` in an interactive terminal once to grant it, or\n' +
        'set `security.requireWorkspaceTrust` to false if you accept the risk.\n',
    );
    return false;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (trusted: boolean): void => {
      if (settled) return;
      settled = true;
      instance.unmount();
      resolve(trusted);
    };

    const instance = render(React.createElement(TrustDialog, { workspace, onDecide: finish }), {
      exitOnCtrlC: true,
    });

    // If Ink exits for any other reason (Ctrl+C), treat it as a refusal rather
        // than leaving the promise pending forever.
    void instance.waitUntilExit().then(() => finish(false));
  });
}
