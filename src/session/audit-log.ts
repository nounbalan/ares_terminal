import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { TokenUsage } from '../domain/usage.js';
import { estimateCost, formatTokens } from '../domain/usage.js';
import { resolveAppPaths } from '../kernel/paths.js';
import { workspaceId } from '../security/trust.js';

/**
 * Audit log — a human-readable, append-only text file recording every
 * interaction with token usage and cost.
 *
 * Stored alongside sessions in the state directory as `<workspace-hash>.audit.txt`.
 *
 * Format is designed to be:
 * - Grep-able (timestamps, structured headers)
 * - Human-readable without tooling
 * - Append-only (safe against crashes)
 * - Importable into a spreadsheet (the USAGE lines are tab-separated)
 */

export interface AuditEntry {
  readonly timestamp: string;
  readonly provider: string;
  readonly model: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly content: string;
  readonly usage?: TokenUsage;
  readonly turnDurationMs?: number;
  readonly toolCalls?: number;
  readonly status?: string;
}

export interface AuditLog {
  /** Record a user message. */
  logUserMessage(content: string): Promise<void>;
  /** Record an assistant response with usage stats. */
  logAssistantResponse(entry: {
    content: string;
    usage: TokenUsage;
    model: string;
    provider: string;
    turnDurationMs: number;
    toolCalls: number;
    status: string;
    measured: boolean;
  }): Promise<void>;
  /** Record a system event (session start, model switch, etc). */
  logEvent(event: string): Promise<void>;
  /** Path to the audit file, for display. */
  readonly path: string;
}

export function createAuditLog(workspace: string, directory?: string): AuditLog {
  const dir = directory ?? join(resolveAppPaths().state, 'sessions');
  const path = join(dir, `${workspaceId(workspace)}.audit.txt`);

  async function append(text: string): Promise<void> {
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await appendFile(path, text, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Audit logging is best-effort — never block the session
    }
  }

  function timestamp(): string {
    return new Date().toISOString();
  }

  return {
    path,

    async logUserMessage(content: string): Promise<void> {
      const lines = [
        ``,
        `${'═'.repeat(72)}`,
        `[${timestamp()}] USER`,
        `${'─'.repeat(72)}`,
        content,
        ``,
      ];
      await append(lines.join('\n'));
    },

    async logAssistantResponse(entry): Promise<void> {
      const cost = estimateCost(entry.model, entry.usage);
      const lines = [
        `[${timestamp()}] ASSISTANT (${entry.provider}/${entry.model})`,
        `${'─'.repeat(72)}`,
        entry.content,
        ``,
        `── USAGE ──────────────────────────────────────────────────────────────`,
        `  Status:         ${entry.status}`,
        `  Input tokens:   ${formatTokens(entry.usage.inputTokens)}${entry.measured ? '' : ' (estimated)'}`,
        `  Output tokens:  ${formatTokens(entry.usage.outputTokens)}${entry.measured ? '' : ' (estimated)'}`,
        ...(entry.usage.cacheReadTokens !== undefined
          ? [`  Cache tokens:   ${formatTokens(entry.usage.cacheReadTokens)}`]
          : []),
        `  Total tokens:   ${formatTokens(entry.usage.inputTokens + entry.usage.outputTokens)}`,
        ...(cost !== undefined ? [`  Est. cost:      $${cost.toFixed(6)}`] : []),
        `  Tool calls:     ${entry.toolCalls}`,
        `  Duration:       ${(entry.turnDurationMs / 1000).toFixed(1)}s`,
        ``,
        `USAGE_LINE\t${timestamp()}\t${entry.provider}\t${entry.model}\t${entry.usage.inputTokens}\t${entry.usage.outputTokens}\t${cost?.toFixed(6) ?? 'N/A'}\t${entry.toolCalls}\t${entry.turnDurationMs}\t${entry.status}`,
        ``,
      ];
      await append(lines.join('\n'));
    },

    async logEvent(event: string): Promise<void> {
      await append(`[${timestamp()}] EVENT: ${event}\n`);
    },
  };
}
