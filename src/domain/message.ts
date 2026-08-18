/**
 * Conversation data model.
 *
 * Two deliberate changes from the previous model:
 *
 * 1. **The `'tool'` role is gone.** It existed as a second, parallel way to
 *    represent tool results, and every provider carried a dead "legacy path"
 *    branch to handle it. Tool results are `tool_result` blocks inside a
 *    `user` message — one representation, no branch.
 *
 * 2. **`toolUseId` is required on results and validated.** Bedrock and
 *    Anthropic-shaped APIs reject a conversation whose `tool_use` and
 *    `tool_result` blocks don't pair up; `assertWellFormed` catches that here
 *    rather than as an opaque 400 from the provider.
 */

export type Role = 'user' | 'assistant';

export interface TextBlock {
  readonly type: 'text';
  readonly text: string;
}

export interface ToolUseBlock {
  readonly type: 'tool_use';
  readonly id: string;
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
}

export interface ToolResultBlock {
  readonly type: 'tool_result';
  readonly toolUseId: string;
  /** Tool name, kept alongside the id: some providers key results by name. */
  readonly toolName: string;
  readonly content: string;
  readonly isError: boolean;
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

export interface Message {
  readonly role: Role;
  readonly content: readonly ContentBlock[];
}

/* ── Constructors ────────────────────────────────────────────────────────── */

export const text = (value: string): TextBlock => ({ type: 'text', text: value });

export const toolUse = (
  id: string,
  name: string,
  input: Readonly<Record<string, unknown>>,
): ToolUseBlock => ({ type: 'tool_use', id, name, input });

export const toolResult = (
  toolUseId: string,
  toolName: string,
  content: string,
  isError = false,
): ToolResultBlock => ({ type: 'tool_result', toolUseId, toolName, content, isError });

export const userMessage = (...content: ContentBlock[]): Message => ({ role: 'user', content });
export const userText = (value: string): Message => userMessage(text(value));
export const assistantMessage = (content: readonly ContentBlock[]): Message => ({
  role: 'assistant',
  content,
});

/* ── Predicates ──────────────────────────────────────────────────────────── */

export const isText = (block: ContentBlock): block is TextBlock => block.type === 'text';
export const isToolUse = (block: ContentBlock): block is ToolUseBlock => block.type === 'tool_use';
export const isToolResult = (block: ContentBlock): block is ToolResultBlock =>
  block.type === 'tool_result';

/* ── Accessors ───────────────────────────────────────────────────────────── */

/** Concatenate all text blocks in a message. */
export function messageText(message: Message): string {
  return message.content.filter(isText).map((block) => block.text).join('');
}

export function toolUses(message: Message): readonly ToolUseBlock[] {
  return message.content.filter(isToolUse);
}

/** Approximate character size of a message, used for context budgeting. */
export function messageSize(message: Message): number {
  let total = 0;
  for (const block of message.content) {
    total += blockSize(block);
  }
  return total;
}

export function blockSize(block: ContentBlock): number {
  switch (block.type) {
    case 'text':
      return block.text.length;
    case 'tool_result':
      return block.content.length;
    case 'tool_use':
      return safeJsonLength(block.input) + block.name.length;
  }
}

function safeJsonLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    // Circular or non-serialisable input — treat as small rather than throwing
    // during a size estimate.
    return 0;
  }
}

/* ── Validation ──────────────────────────────────────────────────────────── */

export interface WellFormednessIssue {
  readonly messageIndex: number;
  readonly problem: string;
}

/**
 * Verify tool_use/tool_result pairing across a transcript.
 *
 * Returns the issues rather than throwing so callers can choose to repair
 * (see `repairTranscript`) instead of failing a whole turn.
 */
export function checkWellFormed(messages: readonly Message[]): readonly WellFormednessIssue[] {
  const issues: WellFormednessIssue[] = [];
  /** tool_use ids emitted by the assistant and not yet answered. */
  const outstanding = new Map<string, number>();

  messages.forEach((message, index) => {
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (isToolUse(block)) {
          if (block.id === '') {
            issues.push({ messageIndex: index, problem: `tool_use "${block.name}" has an empty id` });
          }
          outstanding.set(block.id, index);
        }
      }
      return;
    }
    for (const block of message.content) {
      if (!isToolResult(block)) continue;
      if (!outstanding.delete(block.toolUseId)) {
        issues.push({
          messageIndex: index,
          problem: `tool_result for "${block.toolName}" references unknown tool_use id "${block.toolUseId}"`,
        });
      }
    }
  });

  for (const [id, index] of outstanding) {
    issues.push({ messageIndex: index, problem: `tool_use id "${id}" has no matching tool_result` });
  }
  return issues;
}

/**
 * Make a transcript safe to send to a strict provider.
 *
 * Drops orphan `tool_result` blocks and synthesises placeholder results for
 * unanswered `tool_use` blocks. This is what makes `/resume` on a session that
 * was interrupted mid-tool-call work instead of erroring — the previous
 * implementation restored raw history and let the provider reject it.
 */
export function repairTranscript(messages: readonly Message[]): readonly Message[] {
  const answered = new Set<string>();
  const emitted = new Set<string>();

  for (const message of messages) {
    for (const block of message.content) {
      if (isToolUse(block)) emitted.add(block.id);
      else if (isToolResult(block)) answered.add(block.toolUseId);
    }
  }

  const output: Message[] = [];
  for (const message of messages) {
    const kept = message.content.filter(
      (block) => !isToolResult(block) || emitted.has(block.toolUseId),
    );

    // Any tool_use in this assistant message that never got a result needs a
    // synthetic one, inserted immediately after so ordering stays valid.
    const unanswered =
      message.role === 'assistant'
        ? message.content.filter(isToolUse).filter((block) => !answered.has(block.id))
        : [];

    if (kept.length > 0) output.push({ role: message.role, content: kept });

    if (unanswered.length > 0) {
      output.push(
        userMessage(
          ...unanswered.map((block) =>
            toolResult(
              block.id,
              block.name,
              'Tool did not run: the previous session ended before this call completed.',
              true,
            ),
          ),
        ),
      );
      for (const block of unanswered) answered.add(block.id);
    }
  }
  return output;
}
