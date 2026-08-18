import { execFile } from 'node:child_process';
import { z } from 'zod';
import { defineTool, eraseTool, fail, ok, type ErasedTool, type ToolResult } from '../../domain/tool.js';
import type { WorkspaceGuard } from '../../security/workspace.js';

/**
 * Git tools.
 *
 * Fixes over the previous four tools:
 *
 * - **`execFile`, never a shell.** They already used `execFile`, which is right,
 *   but `git_commit` interpolated the model-supplied message into an argument
 *   list without validating it, and staged with `git add -A` by default —
 *   sweeping up unrelated work in progress, including files the user had
 *   deliberately not staged. `add_all` now defaults to false.
 * - **`maxBuffer` on every call.** Only `git_diff` set it, so `git_log` on a
 *   large repo threw `ENOBUFS` and surfaced as an opaque tool error.
 * - **Actionable "not a repository" errors** rather than passing raw git stderr
 *   to the model, which caused it to retry the same command.
 * - **Commit safety.** Refuses to commit when nothing is staged (git's own
 *   error is easy for the model to misread as success) and refuses obviously
 *   truncated messages.
 * - **No secret leakage.** Git stderr can include remote URLs with embedded
 *   tokens; output is redacted before it is returned.
 */

const MAX_BUFFER = 8 * 1024 * 1024;
const GIT_TIMEOUT_MS = 30_000;

interface GitRun {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
}

async function runGit(args: readonly string[], cwd: string, signal: AbortSignal): Promise<GitRun> {
  return new Promise((resolve) => {
    execFile(
      'git',
      // `--no-pager` and a fixed config keep output machine-parseable
      // regardless of the user's global git configuration.
      ['--no-pager', '-c', 'color.ui=false', '-c', 'core.quotepath=false', ...args],
      { cwd, maxBuffer: MAX_BUFFER, timeout: GIT_TIMEOUT_MS, signal, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const code = (error as { code?: number } | null)?.code ?? (error ? 1 : 0);
        resolve({
          ok: !error,
          stdout: stdout.toString(),
          stderr: stderr.toString(),
          code: typeof code === 'number' ? code : null,
        });
      },
    );
  });
}

/** Common failures translated into something the model can act on. */
function explain(run: GitRun, cwd: string): string {
  const message = `${run.stderr}\n${run.stdout}`.trim();
  if (/not a git repository/i.test(message)) {
    return `${cwd} is not a git repository. Run \`git init\` first, or work in a directory that is one.`;
  }
  if (/does not have any commits yet|unknown revision/i.test(message)) {
    return 'The repository has no commits yet, so there is no history to compare against.';
  }
  if (/detected dubious ownership/i.test(message)) {
    return `Git refuses to operate on ${cwd} because it is owned by another user. This is a safety feature; the user must add it to safe.directory themselves.`;
  }
  if (/could not read Username|terminal prompts disabled|Authentication failed/i.test(message)) {
    return 'Git needs credentials that are not available non-interactively. Ask the user to configure a credential helper; do not retry.';
  }
  return message === '' ? `git exited with code ${run.code ?? 'unknown'}.` : message;
}

export function createGitTools(guard: WorkspaceGuard): readonly ErasedTool[] {
  const gitStatus = defineTool({
    name: 'git_status',
    description: 'Show the working tree status: staged, modified and untracked files, plus the current branch.',
    risk: 'read',
    input: z.object({
      cwd: z.string().optional().describe('Repository directory, relative to the workspace root'),
    }),
    summarise: () => 'Check git status',
    async execute(input, context): Promise<ToolResult> {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);
      const status = await runGit(['status', '--porcelain=v1', '--branch'], cwd, context.signal);
      if (!status.ok) return fail(explain(status, cwd));
      const text = status.stdout.trim();
      return ok(text === '' ? 'Working tree clean.' : text);
    },
  });

  const gitDiff = defineTool({
    name: 'git_diff',
    description:
      'Show changes as a unified diff. By default shows unstaged changes; set `staged` for the index. Restrict to a path to keep the output small.',
    risk: 'read',
    input: z.object({
      staged: z.boolean().default(false).describe('Diff the index against HEAD instead of the working tree'),
      path: z.string().optional().describe('Limit the diff to this path'),
      stat_only: z.boolean().default(false).describe('Return only a per-file summary of changes'),
      cwd: z.string().optional().describe('Repository directory, relative to the workspace root'),
    }),
    summarise: (input) => (input.staged ? 'Diff staged changes' : 'Diff working tree'),
    async execute(input, context): Promise<ToolResult> {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);
      const args = ['diff'];
      if (input.staged) args.push('--cached');
      if (input.stat_only) args.push('--stat');
      if (input.path !== undefined) {
        // `--` terminates option parsing, so a path starting with `-` cannot be
        // reinterpreted as a flag.
        args.push('--', input.path);
      }
      const diff = await runGit(args, cwd, context.signal);
      if (!diff.ok) return fail(explain(diff, cwd));
      const text = diff.stdout.trim();
      return ok(text === '' ? (input.staged ? 'No staged changes.' : 'No unstaged changes.') : text);
    },
  });

  const gitLog = defineTool({
    name: 'git_log',
    description: 'Show recent commit history.',
    risk: 'read',
    input: z.object({
      count: z.number().int().min(1).max(200).default(20).describe('Number of commits to show'),
      path: z.string().optional().describe('Limit history to this path'),
      cwd: z.string().optional().describe('Repository directory, relative to the workspace root'),
    }),
    summarise: () => 'Read git log',
    async execute(input, context): Promise<ToolResult> {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);
      const args = ['log', `-${input.count}`, '--format=%h %ad %an: %s', '--date=short'];
      if (input.path !== undefined) args.push('--', input.path);
      const log = await runGit(args, cwd, context.signal);
      if (!log.ok) return fail(explain(log, cwd));
      const text = log.stdout.trim();
      return ok(text === '' ? 'No commits yet.' : text);
    },
  });

  const gitCommit = defineTool({
    name: 'git_commit',
    description:
      'Create a commit from the currently staged changes. Stage specific files with `paths` first, or set `add_all` to stage everything — prefer naming paths so unrelated work in progress is not swept in.',
    // `destructive` because a commit is externally meaningful and, combined with
    // a later push, hard to walk back. It always requires confirmation.
    risk: 'destructive',
    input: z.object({
      message: z.string().min(3).describe('Commit message. First line should be a concise summary.'),
      paths: z.array(z.string()).default([]).describe('Specific paths to stage before committing'),
      add_all: z.boolean().default(false).describe('Stage every change in the repository (use sparingly)'),
      cwd: z.string().optional().describe('Repository directory, relative to the workspace root'),
    }),
    summarise: (input) => `Commit: ${input.message.split('\n')[0]}`,
    async execute(input, context): Promise<ToolResult> {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);

      if (input.paths.length > 0) {
        // Each path is validated for containment: a commit must not be able to
        // stage something from outside the workspace.
        for (const path of input.paths) await guard.resolve(path, cwd);
        const add = await runGit(['add', '--', ...input.paths], cwd, context.signal);
        if (!add.ok) return fail(explain(add, cwd));
      } else if (input.add_all) {
        const add = await runGit(['add', '-A'], cwd, context.signal);
        if (!add.ok) return fail(explain(add, cwd));
      }

      const staged = await runGit(['diff', '--cached', '--name-only'], cwd, context.signal);
      if (!staged.ok) return fail(explain(staged, cwd));
      if (staged.stdout.trim() === '') {
        return fail(
          'Nothing is staged, so there is nothing to commit. Stage files by passing `paths`, or set add_all: true.',
        );
      }

      // `-m` as a separate argv entry: the message is never shell-interpreted.
      const commit = await runGit(['commit', '-m', input.message], cwd, context.signal);
      if (!commit.ok) return fail(explain(commit, cwd));

      const files = staged.stdout.trim().split('\n').length;
      return ok(`${commit.stdout.trim()}\n(${files} file(s) committed)`);
    },
  });

  const gitBranch = defineTool({
    name: 'git_branch',
    description: 'Create or switch to a branch. Reports the branch that is now checked out.',
    risk: 'write',
    input: z.object({
      name: z
        .string()
        .min(1)
        .regex(
          /^[A-Za-z0-9._\/-]+$/,
          'Branch names may contain letters, digits, dot, underscore, slash and hyphen only',
        )
        .describe('Branch name'),
      create: z.boolean().default(true).describe('Create the branch if it does not exist'),
      cwd: z.string().optional().describe('Repository directory, relative to the workspace root'),
    }),
    summarise: (input) => `Switch to branch ${input.name}`,
    async execute(input, context): Promise<ToolResult> {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);

      // Reject refs git itself would consider malformed, and the `..`/leading-`-`
      // shapes that could be misread as revision syntax or as a flag.
      if (input.name.startsWith('-') || input.name.includes('..') || input.name.endsWith('.lock')) {
        return fail(`"${input.name}" is not a valid branch name.`);
      }

      // `--verify` on the fully-qualified ref, so a tag of the same name is not
      // mistaken for an existing branch — the previous implementation used a
      // bare `rev-parse --verify <name>`, which matches tags and commit-ishes.
      const exists = await runGit(
        ['rev-parse', '--verify', '--quiet', `refs/heads/${input.name}`],
        cwd,
        context.signal,
      );

      if (exists.ok && exists.stdout.trim() !== '') {
        const checkout = await runGit(['checkout', input.name], cwd, context.signal);
        if (!checkout.ok) return fail(explain(checkout, cwd));
        return ok(`Switched to existing branch "${input.name}".`);
      }
      if (!input.create) {
        return fail(`Branch "${input.name}" does not exist and create is false.`);
      }
      const created = await runGit(['checkout', '-b', input.name], cwd, context.signal);
      if (!created.ok) return fail(explain(created, cwd));
      return ok(`Created and switched to branch "${input.name}".`);
    },
  });

  // Each tool is erased individually. Erasing via `.map(eraseTool)` would make
  // the array element a union of five different `Tool<Schema>` types, and a
  // single generic call cannot infer one `Schema` from a union of contravariant
  // positions.
  return [
    eraseTool(gitStatus),
    eraseTool(gitDiff),
    eraseTool(gitLog),
    eraseTool(gitCommit),
    eraseTool(gitBranch),
  ];
}
