import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Message } from '../domain/message.js';
import { readJson, writeJsonAtomic } from '../kernel/fs-atomic.js';
import type { Logger } from '../kernel/logger.js';
import { resolveAppPaths } from '../kernel/paths.js';
import { workspaceId } from '../security/trust.js';

/**
 * Named checkpoints — save and restore conversation snapshots.
 *
 * Unlike the auto-saved session (which is overwritten on every turn), checkpoints
 * are explicitly named by the user and persist until deleted. This lets you:
 * - Save progress before a risky refactor
 * - Branch a conversation by restoring an older checkpoint
 * - Share context by name ("restore from before-auth-changes")
 */

const MAX_CHECKPOINTS_PER_WORKSPACE = 50;

const checkpointSchema = z.object({
  version: z.literal(1),
  name: z.string(),
  workspace: z.string(),
  createdAt: z.string(),
  provider: z.string(),
  model: z.string(),
  messageCount: z.number(),
  messages: z.array(
    z.object({
      role: z.enum(['user', 'assistant']),
      content: z.array(
        z.discriminatedUnion('type', [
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
        ]),
      ),
    }),
  ),
});

type PersistedCheckpoint = z.output<typeof checkpointSchema>;

export interface CheckpointSummary {
  readonly name: string;
  readonly createdAt: string;
  readonly messageCount: number;
  readonly provider: string;
  readonly model: string;
}

export interface CheckpointStore {
  /** Save the current conversation as a named checkpoint. */
  save(
    workspace: string,
    name: string,
    messages: readonly Message[],
    meta: { provider: string; model: string },
  ): Promise<void>;

  /** Restore a named checkpoint, returning its messages. */
  restore(workspace: string, name: string): Promise<readonly Message[] | undefined>;

  /** List all checkpoints for this workspace. */
  list(workspace: string): Promise<readonly CheckpointSummary[]>;

  /** Delete a checkpoint. */
  remove(workspace: string, name: string): Promise<boolean>;
}

export function createCheckpointStore(logger: Logger, directory?: string): CheckpointStore {
  const baseDir = directory ?? join(resolveAppPaths().state, 'checkpoints');

  function dirFor(workspace: string): string {
    return join(baseDir, workspaceId(workspace));
  }

  function fileFor(workspace: string, name: string): string {
    return join(dirFor(workspace), `${sanitiseName(name)}.json`);
  }

  return {
    async save(workspace, name, messages, meta): Promise<void> {
      const dir = dirFor(workspace);
      await mkdir(dir, { recursive: true, mode: 0o700 });

      // Enforce cap
      const existing = await listFiles(dir);
      if (existing.length >= MAX_CHECKPOINTS_PER_WORKSPACE) {
        // Remove oldest
        const sorted = await sortedCheckpoints(dir, existing);
        const toRemove = sorted.slice(0, existing.length - MAX_CHECKPOINTS_PER_WORKSPACE + 1);
        for (const file of toRemove) {
          await rm(join(dir, file), { force: true }).catch(() => {});
        }
      }

      const checkpoint: PersistedCheckpoint = {
        version: 1,
        name,
        workspace,
        createdAt: new Date().toISOString(),
        provider: meta.provider,
        model: meta.model,
        messageCount: messages.length,
        messages: messages as PersistedCheckpoint['messages'],
      };

      await writeJsonAtomic(fileFor(workspace, name), checkpoint, { mode: 0o600 });
      logger.debug('Checkpoint saved.', { workspace, name, messages: messages.length });
    },

    async restore(workspace, name): Promise<readonly Message[] | undefined> {
      const path = fileFor(workspace, name);
      const raw = await readJson<unknown>(path, (error) => {
        logger.warn('Checkpoint file is corrupt.', { path, error });
      });
      if (raw === undefined) return undefined;

      const parsed = checkpointSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn('Checkpoint does not match expected schema.', {
          path,
          issue: parsed.error.issues[0]?.message,
        });
        return undefined;
      }
      return parsed.data.messages as readonly Message[];
    },

    async list(workspace): Promise<readonly CheckpointSummary[]> {
      const dir = dirFor(workspace);
      const files = await listFiles(dir);
      const summaries: CheckpointSummary[] = [];

      for (const file of files) {
        try {
          const content = await readFile(join(dir, file), 'utf8');
          const data = JSON.parse(content) as Record<string, unknown>;
          summaries.push({
            name: typeof data['name'] === 'string' ? data['name'] : file.replace('.json', ''),
            createdAt: typeof data['createdAt'] === 'string' ? data['createdAt'] : 'unknown',
            messageCount: typeof data['messageCount'] === 'number' ? data['messageCount'] : 0,
            provider: typeof data['provider'] === 'string' ? data['provider'] : 'unknown',
            model: typeof data['model'] === 'string' ? data['model'] : 'unknown',
          });
        } catch {
          // Skip corrupt files
        }
      }

      return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async remove(workspace, name): Promise<boolean> {
      const path = fileFor(workspace, name);
      try {
        await rm(path, { force: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Sanitise a checkpoint name for use as a filename. */
function sanitiseName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'unnamed';
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries.filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
}

async function sortedCheckpoints(dir: string, files: string[]): Promise<string[]> {
  const withTime: { file: string; time: string }[] = [];
  for (const file of files) {
    try {
      const content = await readFile(join(dir, file), 'utf8');
      const data = JSON.parse(content) as { createdAt?: string };
      withTime.push({ file, time: data.createdAt ?? '' });
    } catch {
      withTime.push({ file, time: '' });
    }
  }
  return withTime.sort((a, b) => a.time.localeCompare(b.time)).map((e) => e.file);
}
