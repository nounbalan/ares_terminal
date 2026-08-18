import type { AgentCallbacks, TurnOutcome } from '../agent/loop.js';
import type { PermissionRequest, PermissionResponse } from '../agent/permissions.js';
import type { StreamEvent } from '../domain/stream.js';
import { estimateCost, TokenAccount } from '../domain/usage.js';
import { Deferred } from '../kernel/async.js';
import { formatUserError, toAresError } from '../kernel/errors.js';
import { createAuditLog, type AuditLog } from '../session/audit-log.js';
import { parseSlash, type SlashCommand, type SlashContext, type SlashRegistry } from '../slash/types.js';
import type { AgentSession, AppContext } from './bootstrap.js';
import type {
  FormField,
  PermissionPromptModel,
  SelectOption,
  StatusModel,
  ToolEntryItem,
  TranscriptEntry,
} from './ui/types.js';

/**
 * Chat session logic, deliberately outside React.
 *
 * The previous `App.tsx` held all of this in 20 `useState`/`useRef` hooks and one
 * 200-line `useCallback`. That coupling caused concrete bugs — the submit handler
 * declared `[agent, isProcessing]` as dependencies while closing over eleven other
 * values, so any of them could be stale — and made none of it testable without
 * rendering a terminal.
 *
 * The controller owns state, exposes an immutable snapshot, and notifies
 * subscribers. React becomes a pure view over `snapshot()`.
 */

export type PendingPrompt =
  | { readonly kind: 'permission'; readonly model: PermissionPromptModel }
  | { readonly kind: 'form'; readonly title: string; readonly fields: readonly FormField[] }
  | {
      readonly kind: 'select';
      readonly title: string;
      readonly options: readonly SelectOption[];
      readonly hint?: string;
    }
  | { readonly kind: 'confirm'; readonly question: string };

export interface ChatSnapshot {
  /** Entries already finalised; safe to render in Ink's static region. */
  readonly committed: readonly TranscriptEntry[];
  /** Entries still changing (a running tool, a streaming reply). */
  readonly live: readonly TranscriptEntry[];
  readonly streaming: string;
  readonly busy: boolean;
  readonly statusLabel: string;
  readonly turnStartedAt: number | undefined;
  readonly pending: PendingPrompt | undefined;
  readonly status: StatusModel;
  readonly inputHistory: readonly string[];
  readonly exited: boolean;
}

export class ChatController {
  #committed: TranscriptEntry[] = [];
  #live: TranscriptEntry[] = [];
  #streaming = '';
  #busy = false;
  #statusLabel = '';
  #turnStartedAt: number | undefined;
  #pending: PendingPrompt | undefined;
  #pendingResolver: Deferred<unknown> | undefined;
  #inputHistory: string[] = [];
  #exited = false;
  #account = new TokenAccount();
  #contextUsed = 0;
  #turnAbort: AbortController | undefined;
  #listeners = new Set<() => void>();
  #keyCounter = 0;
  #snapshot: ChatSnapshot | undefined;
  #audit: AuditLog;

  constructor(
    private readonly app: AppContext,
    private readonly session: AgentSession,
    private readonly commands: SlashRegistry,
  ) {
    this.#audit = createAuditLog(session.guard.root);
    void this.#audit.logEvent(
      `Session started — provider: ${session.provider.id}, model: ${session.provider.model}, workspace: ${session.guard.root}`,
    );
  }

  /** Path to the audit log file, exposed for /status. */
  get auditPath(): string {
    return this.#audit.path;
  }

  /* ── Subscription ─────────────────────────────────────────────────────── */

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  snapshot(): ChatSnapshot {
    // Memoised so `useSyncExternalStore`-style consumers see a stable reference
    // between notifications and do not re-render on every read.
    this.#snapshot ??= {
      committed: this.#committed,
      live: this.#live,
      streaming: this.#streaming,
      busy: this.#busy,
      statusLabel: this.#statusLabel,
      turnStartedAt: this.#turnStartedAt,
      pending: this.#pending,
      status: this.#buildStatus(),
      inputHistory: this.#inputHistory,
      exited: this.#exited,
    };
    return this.#snapshot;
  }

  #emit(): void {
    this.#snapshot = undefined;
    for (const listener of this.#listeners) listener();
  }

  /* ── Seeding, before the first turn ──────────────────────────────────── */

  /** Add a startup notice, e.g. an MCP connection result. */
  pushNotice(text: string): void {
    this.#push({ kind: 'notice', text });
  }

  /** Add a startup error, e.g. an MCP server that failed to connect. */
  pushError(text: string): void {
    this.#push({ kind: 'error', text });
  }

  /* ── Input ────────────────────────────────────────────────────────────── */

  /** Handle a line of user input: a slash command or a prompt for the agent. */
  async submit(input: string): Promise<void> {
    const text = input.trim();
    if (text === '' || this.#busy) return;

    this.#inputHistory = [...this.#inputHistory.filter((entry) => entry !== text), text].slice(-100);
    this.#push({ kind: 'user', text });

    const parsed = parseSlash(text);
    if (parsed !== undefined) {
      await this.#runSlash(parsed.name, parsed.argv, text);
      return;
    }
    await this.#runTurn(text);
  }

  /** Interrupt the current turn, or cancel the open prompt. */
  interrupt(): void {
    if (this.#pending !== undefined) {
      this.#resolvePending(new Error('cancelled'), true);
      return;
    }
    if (this.#busy) {
      this.#statusLabel = 'Interrupting…';
      this.session.loop.abort();
      this.#turnAbort?.abort();
      this.#emit();
    }
  }

  async undo(): Promise<void> {
    if (this.#busy) return;
    const command = this.commands.get('undo');
    if (command) await this.#runSlash(command.name, [], '/undo');
  }

  /* ── Prompt answers, called by the UI ─────────────────────────────────── */

  answerPermission(answer: 'allow' | 'always' | 'deny', note?: string): void {
    this.#resolvePending({ answer, ...(note !== undefined ? { note } : {}) } satisfies PermissionResponse);
  }

  answerForm(answers: Record<string, string>): void {
    this.#resolvePending(answers);
  }

  answerSelect(option: SelectOption): void {
    this.#resolvePending(option);
  }

  answerConfirm(value: boolean): void {
    this.#resolvePending(value);
  }

  cancelPrompt(): void {
    this.#resolvePending(new Error('cancelled'), true);
  }

  /* ── Permission prompter, handed to the broker ────────────────────────── */

  readonly prompter = async (request: PermissionRequest): Promise<PermissionResponse> => {
    const detail = summariseInput(request.input);
    const answer = await this.#ask<PermissionResponse>({
      kind: 'permission',
      model: {
        toolName: request.toolName,
        summary: request.summary,
        risk: request.risk,
        reasons: request.reasons,
        detail,
      },
    });
    return answer ?? { answer: 'deny' };
  };

  /* ── Turn execution ───────────────────────────────────────────────────── */

  async #runTurn(text: string): Promise<void> {
    this.#busy = true;
    this.#turnStartedAt = Date.now();
    this.#statusLabel = '';
    this.#streaming = '';
    this.#turnAbort = new AbortController();
    this.#emit();

    // Audit: log the user's input
    void this.#audit.logUserMessage(text);

    /** Tool entries for the round currently executing. */
    let toolEntry: { key: string; items: ToolEntryItem[] } | undefined;

    const callbacks: AgentCallbacks = {
      onStreamEvent: (event: StreamEvent) => {
        if (event.type === 'text_delta') {
          this.#streaming += event.text;
          this.#emit();
        }
        if (event.type === 'message_end' && event.usage !== undefined) {
          this.#account.record(event.usage, true);
          this.#contextUsed = this.session.contextManager.utilisation(
            event.usage.inputTokens,
            this.session.systemPrompt,
            this.session.registry.specs(),
          );
          this.#emit();
        }
      },

      onIteration: () => {
        // Committing the streamed text before tools run means the answer so far
        // moves into scrollback and the repainting region stays small.
        this.#flushStreaming();
      },

      onNotice: (message: string) => {
        this.#push({ kind: 'notice', text: message });
      },

      onToolStart: (event) => {
        this.#flushStreaming();
        const item: ToolEntryItem = {
          id: event.id,
          name: event.name,
          summary: event.summary,
          status: 'running',
          startedAt: Date.now(),
        };
        if (toolEntry === undefined) {
          const key = this.#nextKey();
          toolEntry = { key, items: [item] };
          this.#live = [...this.#live, { key, kind: 'tools', tools: toolEntry.items }];
        } else {
          toolEntry.items = [...toolEntry.items, item];
          this.#replaceLive(toolEntry.key, { key: toolEntry.key, kind: 'tools', tools: toolEntry.items });
        }
        this.#emit();
      },

      onToolFinish: (event) => {
        if (toolEntry === undefined) return;
        const display = event.result.display;
        toolEntry.items = toolEntry.items.map((item) =>
          item.id === event.id
            ? {
                ...item,
                status: event.result.isError ? 'error' : 'ok',
                durationMs: event.durationMs,
                fromCache: event.fromCache,
                ...(display?.kind === 'diff'
                  ? {
                      diff: {
                        path: this.session.guard.display(display.path),
                        created: display.created,
                        added: display.added,
                        removed: display.removed,
                        hunks: display.hunks,
                      },
                    }
                  : {}),
                ...(display?.kind === 'command'
                  ? {
                      output: {
                        text: display.output,
                        exitCode: display.exitCode,
                        truncated: display.truncated,
                      },
                    }
                  : {}),
              }
            : item,
        );
        this.#replaceLive(toolEntry.key, { key: toolEntry.key, kind: 'tools', tools: toolEntry.items });

        // Once every tool in the round has finished, the entry is final and can
        // be committed to the static region.
        if (toolEntry.items.every((item) => item.status !== 'running')) {
          this.#commitLive();
          toolEntry = undefined;
        }
        this.#emit();
      },
    };

    let outcome: TurnOutcome;
    try {
      outcome = await this.session.loop.run(text, callbacks);
    } catch (error) {
      outcome = {
        status: 'failed',
        iterations: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
        usageMeasured: false,
        toolCalls: 0,
        error: toAresError(error),
      };
    }

    this.#flushStreaming();
    this.#commitLive();
    this.#reportOutcome(outcome);

    // Audit: log the assistant response with usage
    const turnDuration = this.#turnStartedAt !== undefined ? Date.now() - this.#turnStartedAt : 0;
    const assistantText = this.#getLastAssistantText();
    void this.#audit.logAssistantResponse({
      content: assistantText,
      usage: outcome.usage,
      model: this.session.provider.model,
      provider: this.session.provider.id,
      turnDurationMs: turnDuration,
      toolCalls: outcome.toolCalls,
      status: outcome.status,
      measured: outcome.usageMeasured,
    });

    this.#busy = false;
    this.#statusLabel = '';
    this.#turnStartedAt = undefined;
    this.#turnAbort = undefined;
    this.#emit();

    // Persistence is best-effort and must never surface as a turn failure.
    await this.app.sessions
      .save(this.session.guard.root, this.session.loop.history, {
        provider: this.session.provider.id,
        model: this.session.provider.model,
      })
      .catch(() => {});

    // Auto-checkpoint: save a named snapshot after every completed turn so the
    // user can restore to any point in the conversation via /checkpoint restore.
    if (outcome.status === 'completed' || outcome.status === 'budget_exhausted') {
      const turnNumber = this.session.loop.history.filter((m) => m.role === 'user').length;
      const autoName = `${String(turnNumber).padStart(3, '0')}-${slugFromHistory(this.session.loop.history)}`;
      await this.app.checkpoints
        .save(this.session.guard.root, autoName, this.session.loop.history, {
          provider: this.session.provider.id,
          model: this.session.provider.model,
        })
        .catch(() => {});
    }
  }

  #reportOutcome(outcome: TurnOutcome): void {
    switch (outcome.status) {
      case 'completed':
        break;
      case 'aborted':
        this.#push({ kind: 'notice', text: 'Interrupted.' });
        break;
      case 'budget_exhausted':
        this.#push({
          kind: 'notice',
          text: `Stopped after ${outcome.iterations} steps (the configured limit). Raise it with \`ares config set agent.maxIterations <n>\` if this task legitimately needs more.`,
        });
        break;
      case 'stalled':
        this.#push({
          kind: 'notice',
          text: 'Stopped because the agent was repeating itself. Try a narrower request, or /clear and start again.',
        });
        break;
      case 'failed':
        this.#push({
          kind: 'error',
          text: formatUserError(outcome.error ?? new Error('The turn failed.'), {
            debug: this.app.options.debug === true,
          }),
        });
        break;
    }
  }

  /* ── Slash dispatch ───────────────────────────────────────────────────── */

  async #runSlash(name: string, argv: readonly string[], rawInput: string): Promise<void> {
    const command = this.commands.get(name);
    if (!command) {
      const suggestion = this.commands.suggest(name);
      this.#push({
        kind: 'error',
        text: `Unknown command /${name}.${suggestion !== undefined ? ` Did you mean /${suggestion}?` : ''} Try /help.`,
      });
      return;
    }

    this.#busy = true;
    this.#statusLabel = `/${command.name}`;
    this.#turnStartedAt = Date.now();
    const abort = new AbortController();
    this.#turnAbort = abort;
    this.#emit();

    try {
      await command.execute(this.#slashContext(command, argv, rawInput, abort.signal));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#push(
        message === 'cancelled'
          ? { kind: 'notice', text: 'Cancelled.' }
          : { kind: 'error', text: formatUserError(error, { debug: this.app.options.debug === true }) },
      );
    } finally {
      this.#busy = false;
      this.#statusLabel = '';
      this.#turnStartedAt = undefined;
      this.#turnAbort = undefined;
      this.#emit();
    }
  }

  #slashContext(
    _command: SlashCommand,
    argv: readonly string[],
    rawInput: string,
    signal: AbortSignal,
  ): SlashContext {
    return {
      app: this.app,
      session: this.session,
      argv,
      rawInput,
      signal,
      print: (text) => this.#push({ kind: 'assistant', text }),
      notice: (text) => this.#push({ kind: 'notice', text }),
      error: (text) => this.#push({ kind: 'error', text }),
      resetTranscript: () => {
        this.#committed = [];
        this.#live = [];
        this.#account.reset();
        this.#contextUsed = 0;
        this.#emit();
      },
      setStatus: (text) => {
        this.#statusLabel = text;
        this.#emit();
      },
      form: async (title, fields) => {
        const answers = await this.#ask<Record<string, string>>({ kind: 'form', title, fields });
        if (answers === undefined) throw new Error('cancelled');
        return answers;
      },
      select: async (title, options, hint) => {
        const chosen = await this.#ask<SelectOption>({
          kind: 'select',
          title,
          options,
          ...(hint !== undefined ? { hint } : {}),
        });
        if (chosen === undefined) throw new Error('cancelled');
        return chosen;
      },
      confirm: async (question) => (await this.#ask<boolean>({ kind: 'confirm', question })) ?? false,
      quit: () => {
        this.#exited = true;
        this.#emit();
      },
    };
  }

  /* ── Prompt plumbing ──────────────────────────────────────────────────── */

  /** Show a modal prompt and wait. Resolves `undefined` when cancelled. */
  async #ask<T>(prompt: PendingPrompt): Promise<T | undefined> {
    // Serialise prompts: a tool batch could otherwise request two approvals
    // concurrently and the second would overwrite the first, orphaning a promise
    // that never settles — which is how the old UI could deadlock.
    while (this.#pending !== undefined) {
      await this.#pendingResolver?.promise.catch(() => undefined);
    }

    const deferred = new Deferred<unknown>();
    this.#pending = prompt;
    this.#pendingResolver = deferred;
    this.#emit();

    try {
      return (await deferred.promise) as T;
    } catch {
      return undefined;
    } finally {
      this.#pending = undefined;
      this.#pendingResolver = undefined;
      this.#emit();
    }
  }

  #resolvePending(value: unknown, isError = false): void {
    const resolver = this.#pendingResolver;
    if (!resolver) return;
    this.#pending = undefined;
    this.#pendingResolver = undefined;
    if (isError) resolver.reject(value);
    else resolver.resolve(value);
    this.#emit();
  }

  /* ── Transcript helpers ───────────────────────────────────────────────── */

  #nextKey(): string {
    this.#keyCounter += 1;
    return `e${this.#keyCounter}`;
  }

  #push(entry: Omit<TranscriptEntry, 'key'>): void {
    this.#committed = [...this.#committed, { ...entry, key: this.#nextKey() }];
    this.#emit();
  }

  /** Move the streamed buffer into a committed assistant entry. */
  #flushStreaming(): void {
    if (this.#streaming.trim() === '') {
      this.#streaming = '';
      return;
    }
    this.#committed = [
      ...this.#committed,
      { key: this.#nextKey(), kind: 'assistant', text: this.#streaming },
    ];
    this.#streaming = '';
    this.#emit();
  }

  #replaceLive(key: string, entry: TranscriptEntry): void {
    this.#live = this.#live.map((existing) => (existing.key === key ? entry : existing));
  }

  #commitLive(): void {
    if (this.#live.length === 0) return;
    this.#committed = [...this.#committed, ...this.#live];
    this.#live = [];
  }

  /** Extract the text of the most recent assistant entries for the audit log. */
  #getLastAssistantText(): string {
    const parts: string[] = [];
    // Walk backwards through committed entries to find the assistant text from this turn
    for (let i = this.#committed.length - 1; i >= 0; i--) {
      const entry = this.#committed[i];
      if (entry === undefined) break;
      if (entry.kind === 'assistant' && entry.text !== undefined) {
        parts.unshift(entry.text);
      } else if (entry.kind === 'user') {
        break; // stop when we hit the user's input
      }
    }
    return parts.join('\n').slice(0, 10_000); // cap for very long responses
  }

  #buildStatus(): StatusModel {
    const total = this.#account.total;
    const cost = estimateCost(this.session.provider.model, total);
    return {
      provider: this.session.provider.id,
      model: this.session.provider.model,
      workspace: this.session.guard.root,
      version: this.app.version,
      contextUsed: this.#contextUsed,
      totalTokens: total.inputTokens + total.outputTokens,
      ...(cost !== undefined ? { cost } : {}),
      measured: this.#account.fullyMeasured,
      undoDepth: this.session.journal.depth,
      busy: this.#busy,
      mcpServers: this.session.mcpReports
        .filter((report) => report.connected)
        .map((report) => ({ name: report.name, tools: report.toolCount })),
    };
  }
}

/** Compact one-line rendering of a tool input for the permission dialog. */
function summariseInput(input: Readonly<Record<string, unknown>>): string {
  const entries = Object.entries(input);
  if (entries.length === 0) return '';
  const parts = entries.slice(0, 4).map(([key, value]) => {
    const rendered =
      typeof value === 'string'
        ? value
        : (() => {
            try {
              return JSON.stringify(value) ?? String(value);
            } catch {
              return '[unserialisable]';
            }
          })();
    const clipped = rendered.length > 120 ? `${rendered.slice(0, 120)}…` : rendered;
    return `${key}=${clipped}`;
  });
  return parts.join('  ');
}

/**
 * Generate a slug from the last user message in the history.
 * Takes the first ~5 words of the most recent user input.
 * E.g. "Hi, how are you doing today?" → "hi-how-are-you-doing"
 */
function slugFromHistory(history: readonly import('../domain/message.js').Message[]): string {
  // Find the most recent user message
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg?.role !== 'user') continue;
    for (const block of msg.content) {
      if (block.type === 'text' && block.text.trim() !== '') {
        return textToSlug(block.text);
      }
    }
  }
  return 'checkpoint';
}

function textToSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter((w) => w !== '')
    .slice(0, 5)
    .join('-')
    .slice(0, 40) || 'checkpoint';
}
