import type { AgentSession } from '../cli/bootstrap.js';
import type { AppContext } from '../cli/bootstrap.js';
import type { FormField, SelectOption } from '../cli/ui/types.js';

/**
 * In-chat slash commands.
 *
 * The previous design had two disjoint command systems: a `CommandRegistry` of
 * `SlashCommand` objects, and a series of hardcoded `if (parsed?.name === ...)`
 * branches inside `App.handleSubmit` for `/clear`, `/resume`, `/compact`,
 * `/usage` and `/help` — because those needed access to component state. The
 * result was that `/help` listed only registry commands and omitted the
 * hardcoded ones, and the two sets could not share behaviour.
 *
 * Here every command is a registry entry, and the context exposes the operations
 * a command might need (history manipulation, output, prompting) as an explicit
 * interface. There is one dispatch path.
 */

export interface SlashContext {
  readonly app: AppContext;
  readonly session: AgentSession;
  /** Raw argument string after the command name. */
  readonly argv: readonly string[];
  readonly rawInput: string;

  /** Append a message to the transcript. */
  print(text: string): void;
  /** Append a dimmed status line. */
  notice(text: string): void;
  /** Append an error. */
  error(text: string): void;
  /** Replace the transcript entirely (used by `/clear`). */
  resetTranscript(): void;
  /** Set the working-indicator label while the command runs. */
  setStatus(text: string): void;

  /** Collect fields from the user. Rejects if cancelled. */
  form(title: string, fields: readonly FormField[]): Promise<Record<string, string>>;
  /** Ask the user to pick one option. Rejects if cancelled. */
  select(title: string, options: readonly SelectOption[], hint?: string): Promise<SelectOption>;
  /** Yes/no confirmation. */
  confirm(question: string): Promise<boolean>;

  /** Request that the chat loop exit. */
  quit(): void;
  /** Fires when the user presses Esc. */
  readonly signal: AbortSignal;
}

export interface SlashCommand {
  readonly name: string;
  readonly summary: string;
  readonly usage: string;
  readonly aliases?: readonly string[];
  execute(context: SlashContext): Promise<void>;
}

export interface ParsedSlash {
  readonly name: string;
  readonly argv: readonly string[];
}

/**
 * Parse a slash command.
 *
 * Quote-aware, unlike the previous `input.slice(1).split(/\s+/)` — so
 * `/config set jira.baseUrl "https://x.atlassian.net"` no longer split the URL
 * across two arguments.
 */
export function parseSlash(input: string): ParsedSlash | undefined {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return undefined;

  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;

  for (const character of trimmed.slice(1)) {
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
      else current += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (current !== '') {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += character;
  }
  if (current !== '') tokens.push(current);

  const name = tokens[0];
  if (name === undefined || name === '') return undefined;
  return { name: name.toLowerCase(), argv: tokens.slice(1) };
}

export class SlashRegistry {
  #commands = new Map<string, SlashCommand>();
  #aliases = new Map<string, string>();

  register(command: SlashCommand): void {
    this.#commands.set(command.name, command);
    for (const alias of command.aliases ?? []) this.#aliases.set(alias, command.name);
  }

  get(name: string): SlashCommand | undefined {
    return this.#commands.get(name) ?? this.#commands.get(this.#aliases.get(name) ?? '');
  }

  list(): readonly SlashCommand[] {
    return [...this.#commands.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Closest command name, for "did you mean" on a typo. */
  suggest(name: string): string | undefined {
    let best: string | undefined;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of [...this.#commands.keys(), ...this.#aliases.keys()]) {
      const score = distance(name, candidate);
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    return bestScore <= 2 ? best : undefined;
  }
}

function distance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}
