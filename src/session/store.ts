import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Message } from '../domain/message.js';
import { readJson, removeFile, writeJsonAtomic } from '../kernel/fs-atomic.js';
import type { Logger } from '../kernel/logger.js';
import { resolveAppPaths } from '../kernel/paths.js';
import { workspaceId } from '../security/trust.js';

/**
 * Conversation persistence, one session per workspace.
 *
 * Fixes over the previous store:
 *  - **Validated on read.** It did `JSON.parse(raw)` and cast to `SessionData`,
 *    so a hand-edited or partially written file produced a `Message[]` full of
 *    `undefined`, which then failed deep inside a provider's message converter
 *    with an unrelated-looking error.
 *  - **Atomic writes at 0600.** A session transcript contains whatever the user
 *    discussed, including secrets pasted into chat.
 *  - **A collision-free key.** The filename was
 *    `Buffer.from(dir).toString('base64url').slice(0, 32)` — a *prefix* of an
 *    encoding, so two projects with a long common path prefix
 *    (`/Users/me/work/very-long-name/{a,b}`) mapped to the same session file and
 *    silently shared history. Now it is a SHA-256 prefix.
 *  - **Bounded size.** No cap existed, so a long-running project accumulated a
 *    session file of tens of megabytes that was read and parsed on every start.
 */

const MAX_PERSISTED_MESSAGES = 400;
const MAX_PERSISTED_CHARS = 4 * 1024 * 1024;

const contentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal('tool_result'),
    toolUseId: z.string(),
    toolName: z.string(),
    content: z.string(),
    isError: z.boolean(),
  }),
]);

const messageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.array(contentBlockSchema),
});

const sessionSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  workspace: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  provider: z.string().optional(),
  model: z.string().optional(),
  messages: z.array(messageSchema),
});

export type PersistedSession = z.output<typeof sessionSchema>;

export interface SessionSummary {
  readonly id: string;
  readonly workspace: string;
  readonly updatedAt: string;
  readonly messageCount: number;
}

export interface SessionStore {
  load(workspace: string): Promise<PersistedSession | undefined>;
  save(workspace: string, messages: readonly Message[], meta: { provider: string; model: string }): Promise<void>;
  clear(workspace: string): Promise<void>;
  list(): Promise<readonly SessionSummary[]>;
}

export function createSessionStore(logger: Logger, directory?: string): SessionStore {
  const dir = directory ?? join(resolveAppPaths().state, 'sessions');
  const pathFor = (workspace: string): string => join(dir, `${workspaceId(workspace)}.json`);

  return {
    async load(workspace: string): Promise<PersistedSession | undefined> {
      const path = pathFor(workspace);
      const raw = await readJson<unknown>(path, (error) =>
        logger.warn('Session file is not valid JSON; ignoring it.', { path, error }),
      );
      if (raw === undefined) return undefined;

      const parsed = sessionSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn('Session file does not match the expected shape; ignoring it.', {
          path,
          issue: parsed.error.issues[0]?.message,
        });
        return undefined;
      }
      return parsed.data;
    },

    async save(workspace, messages, meta): Promise<void> {
      const path = pathFor(workspace);
      const existing = await readJson<unknown>(path).then((raw) => {
        const parsed = sessionSchema.safeParse(raw);
        return parsed.success ? parsed.data : undefined;
      });

      const trimmed = trimForPersistence(messages);
      const now = new Date().toISOString();
      const session: PersistedSession = {
        version: 1,
        id: existing?.id ?? randomUUID(),
        workspace,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        provider: meta.provider,
        model: meta.model,
        messages: trimmed as PersistedSession['messages'],
      };

      try {
        await writeJsonAtomic(path, session, { mode: 0o600 });
      } catch (error) {
        // Persistence is a convenience. Failing to save must never lose the
        // user's in-memory conversation or abort their turn.
        logger.warn('Could not save the session.', { path, error });
      }
    },

    async clear(workspace: string): Promise<void> {
      await removeFile(pathFor(workspace));
    },

    async list(): Promise<readonly SessionSummary[]> {
      const files = await readdir(dir).catch(() => [] as string[]);
      const summaries: SessionSummary[] = [];
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const parsed = sessionSchema.safeParse(await readJson<unknown>(join(dir, file)));
        if (!parsed.success) continue;
        summaries.push({
          id: parsed.data.id,
          workspace: parsed.data.workspace,
          updatedAt: parsed.data.updatedAt,
          messageCount: parsed.data.messages.length,
        });
      }
      return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
  };
}

/**
 * Cap what gets written to disk.
 *
 * Trims from the front by message count and then by total size, keeping the most
 * recent exchanges — which are what `/resume` is actually for.
 */
function trimForPersistence(messages: readonly Message[]): readonly Message[] {
  let working =
    messages.length > MAX_PERSISTED_MESSAGES
      ? messages.slice(messages.length - MAX_PERSISTED_MESSAGES)
      : messages;

  let total = sizeOf(working);
  while (total > MAX_PERSISTED_CHARS && working.length > 2) {
    working = working.slice(1);
    total = sizeOf(working);
  }
  return working;
}

function sizeOf(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) {
    for (const block of message.content) {
      total +=
        block.type === 'text'
          ? block.text.length
          : block.type === 'tool_result'
            ? block.content.length
            : 200;
    }
  }
  return total;
}
