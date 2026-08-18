import type { z } from 'zod';
import type { Logger } from '../kernel/logger.js';

/**
 * Tool contract.
 *
 * Changes from the previous `Tool` interface, each of which fixes a concrete
 * problem:
 *
 * - **`execute` receives parsed, typed input.** Before, it took
 *   `Record<string, unknown>` and every tool re-cast it with a hand-written
 *   `as { path: string; ... }` immediately after the registry had *already*
 *   validated with Zod. Duplicated, and the cast could silently disagree with
 *   the schema.
 *
 * - **`execute` receives a `ToolContext`.** Tools needed the workspace root, an
 *   abort signal and a logger. Previously they reached for `process.cwd()`
 *   directly, which is why `edit_file` and `append_file` ignored the agent's
 *   working directory while `read_file` and `write_file` honoured it.
 *
 * - **`risk` replaces `dangerous: boolean` + `isDangerous()`.** A single
 *   boolean cannot express "reads are free, writes need review, `rm -rf` needs
 *   an explicit confirmation", and the two mechanisms could contradict.
 */

export type ToolRisk =
  /** No side effects outside the process. Never prompts. */
  | 'read'
  /** Mutates the workspace. Reversible via the undo journal. */
  | 'write'
  /** Runs arbitrary code, or mutates state outside the workspace. Always prompts. */
  | 'execute'
  /** Irreversible or externally visible (force push, PR vote, ticket write). */
  | 'destructive';

export const RISK_ORDER: Record<ToolRisk, number> = {
  read: 0,
  write: 1,
  execute: 2,
  destructive: 3,
};

export interface ToolContext {
  /** Absolute path all filesystem access is confined to. */
  readonly workspaceRoot: string;
  /** Default working directory for shell commands and relative paths. */
  readonly cwd: string;
  /** Cancelled when the user interrupts. Tools must honour it. */
  readonly signal: AbortSignal;
  readonly logger: Logger;
  /** Per-invocation deadline in ms, enforced by the registry. */
  readonly timeoutMs: number;
}

export interface ToolResult {
  /** Text handed back to the model. Should be information-dense and bounded. */
  readonly content: string;
  readonly isError: boolean;
  /**
   * Structured detail for the UI (diffs, exit codes, paths). Never sent to the
   * model — that's what `content` is for.
   */
  readonly display?: ToolDisplay;
}

export type ToolDisplay =
  | { readonly kind: 'diff'; readonly path: string; readonly created: boolean; readonly added: number; readonly removed: number; readonly hunks: readonly DiffLine[] }
  | { readonly kind: 'command'; readonly command: string; readonly exitCode: number | null; readonly durationMs: number; readonly output: string; readonly truncated: boolean }
  | { readonly kind: 'list'; readonly title: string; readonly items: readonly string[]; readonly total: number };

export interface DiffLine {
  readonly kind: 'add' | 'remove' | 'context';
  /** Line number in the resulting file for adds/context, in the original for removes. */
  readonly lineNumber: number;
  readonly text: string;
}

export const ok = (content: string, display?: ToolDisplay): ToolResult => ({
  content,
  isError: false,
  ...(display !== undefined ? { display } : {}),
});

export const fail = (content: string, display?: ToolDisplay): ToolResult => ({
  content,
  isError: true,
  ...(display !== undefined ? { display } : {}),
});

/**
 * A registered tool.
 *
 * `Schema` is inferred at the definition site by `defineTool`, so `execute`
 * sees a fully typed input object with no casts.
 */
export interface Tool<Schema extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>> {
  readonly name: string;
  /** Shown to the model. This is prompt surface — keep it precise. */
  readonly description: string;
  readonly input: Schema;
  readonly risk: ToolRisk;
  /**
   * Escalate risk for a specific invocation, e.g. `execute_command` raising
   * `execute` to `destructive` when the command matches `rm -rf`. May only
   * escalate; the registry ignores attempts to lower the declared risk.
   */
  readonly escalate?: (input: z.output<Schema>) => ToolRisk | undefined;
  /** One-line summary of a call, used in the UI and permission prompt. */
  readonly summarise?: (input: z.output<Schema>) => string;
  readonly execute: (input: z.output<Schema>, context: ToolContext) => Promise<ToolResult>;
}

/**
 * Type-erased tool, as stored by the registry.
 *
 * `Tool<Schema>` is contravariant in `Schema` (because `execute`, `escalate` and
 * `summarise` all *accept* `z.output<Schema>`), so `Tool<Specific>` is correctly
 * *not* assignable to `Tool<ZodObject<ZodRawShape>>`. Rather than sprinkle casts
 * at every `register()` call, erasure happens once, here, in `eraseTool`.
 *
 * The cast inside `eraseTool` is sound because the registry validates input
 * against `tool.input` before dispatching, so the value handed to the callbacks
 * really is `z.output<Schema>`.
 */
export interface ErasedTool {
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodObject<z.ZodRawShape>;
  readonly risk: ToolRisk;
  readonly escalate?: (input: unknown) => ToolRisk | undefined;
  readonly summarise?: (input: unknown) => string;
  readonly execute: (input: unknown, context: ToolContext) => Promise<ToolResult>;
}

export function eraseTool<Schema extends z.ZodObject<z.ZodRawShape>>(tool: Tool<Schema>): ErasedTool {
  type Parsed = z.output<Schema>;
  return {
    name: tool.name,
    description: tool.description,
    input: tool.input as unknown as z.ZodObject<z.ZodRawShape>,
    risk: tool.risk,
    ...(tool.escalate !== undefined
      ? { escalate: (input: unknown) => tool.escalate?.(input as Parsed) }
      : {}),
    ...(tool.summarise !== undefined
      ? { summarise: (input: unknown) => tool.summarise?.(input as Parsed) ?? tool.name }
      : {}),
    execute: (input: unknown, context: ToolContext) => tool.execute(input as Parsed, context),
  };
}

/**
 * Define a tool with full inference.
 *
 * @example
 * const readFile = defineTool({
 *   name: 'read_file',
 *   input: z.object({ path: z.string() }),
 *   risk: 'read',
 *   async execute({ path }, ctx) { ... }   // `path` is `string`, no cast
 * });
 */
export function defineTool<Schema extends z.ZodObject<z.ZodRawShape>>(
  tool: Tool<Schema>,
): Tool<Schema> {
  return tool;
}

/** The wire format handed to a provider as a tool/function definition. */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}
