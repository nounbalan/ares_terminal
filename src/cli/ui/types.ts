import type { ToolRisk } from '../../domain/tool.js';
import type { DiffLine } from '../../domain/tool.js';

/**
 * View models for the terminal UI.
 *
 * The UI renders only these — it never receives a `Message`, a `ToolResult` or a
 * provider event directly. The previous `App.tsx` was 619 lines that owned the
 * agent lifecycle, session persistence, slash-command dispatch, usage accounting,
 * cost calculation and the update check, all inside one component with 20 pieces
 * of `useState`/`useRef`. That is why its `handleSubmit` callback declared
 * `[agent, isProcessing]` as its dependency array while closing over eleven other
 * values — a stale-closure bug waiting to happen.
 */

export type EntryKind = 'user' | 'assistant' | 'notice' | 'error' | 'tools';

export interface ToolEntryItem {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly status: 'running' | 'ok' | 'error';
  readonly startedAt: number;
  readonly durationMs?: number;
  readonly fromCache?: boolean;
  readonly diff?: {
    readonly path: string;
    readonly created: boolean;
    readonly added: number;
    readonly removed: number;
    readonly hunks: readonly DiffLine[];
  };
  readonly output?: { readonly text: string; readonly exitCode: number | null; readonly truncated: boolean };
}

export interface TranscriptEntry {
  readonly key: string;
  readonly kind: EntryKind;
  readonly text?: string;
  readonly tools?: readonly ToolEntryItem[];
}

export interface StatusModel {
  readonly provider: string;
  readonly model: string;
  readonly workspace: string;
  readonly version: string;
  /** 0..1 fraction of the usable context budget consumed. */
  readonly contextUsed: number;
  readonly totalTokens: number;
  /** USD estimate, or undefined when the model has no published price. */
  readonly cost?: number;
  /** False when token counts are estimated rather than reported. */
  readonly measured: boolean;
  readonly undoDepth: number;
  readonly busy: boolean;
  readonly mcpServers: readonly { name: string; tools: number }[];
}

export interface PermissionPromptModel {
  readonly toolName: string;
  readonly summary: string;
  readonly risk: ToolRisk;
  readonly reasons: readonly string[];
  readonly detail: string;
}

export interface FormField {
  readonly key: string;
  readonly label: string;
  readonly hint?: string;
  readonly optional?: boolean;
  /** Mask the input as it is typed. */
  readonly secret?: boolean;
}

export interface SelectOption {
  readonly key: string;
  readonly label: string;
  readonly detail?: string;
}
