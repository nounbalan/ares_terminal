# ARES — Detailed Codebase Documentation

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Project Structure](#project-structure)
3. [End-to-End Code Flow](#end-to-end-code-flow)
4. [Component-by-Component Explanation](#component-by-component-explanation)
5. [Data Flow](#data-flow)
6. [Control Flow](#control-flow)
7. [API Flow (LLM Provider Interaction)](#api-flow-llm-provider-interaction)
8. [Configuration & Data Layer](#configuration--data-layer)
9. [Error Handling and Logging](#error-handling-and-logging)
10. [Dependencies and Integrations](#dependencies-and-integrations)
11. [Execution Examples](#execution-examples)
12. [Sequence & Flow Diagrams](#sequence--flow-diagrams)
13. [Important Design Decisions](#important-design-decisions)
14. [Potential Issues and Improvements](#potential-issues-and-improvements)

---

## Architecture Overview

ARES (Autonomous Reasoning & Execution System) is a terminal-based AI coding agent built in TypeScript. It operates as a CLI application that connects to an LLM provider (AWS Bedrock, local Ollama, or an HTTP gateway), accepts user prompts, sends them to the model along with tool definitions, executes the tool calls the model requests, and feeds results back — in a loop — until the model produces a final text response.

The system follows a **layered architecture** with explicit dependency injection:

```mermaid
graph TD
    A[CLI Layer - Commander + Ink] --> B[Chat Controller]
    B --> C[Agent Loop]
    C --> D[LLM Provider]
    C --> E[Tool Executor]
    E --> F[Tool Registry]
    F --> G[Built-in Tools fs/git/shell]
    F --> H[MCP Tools]
    E --> I[Permission Broker]
    C --> J[Context Manager]
    B --> K[Slash Commands]
    L[Config Service] --> C
    M[Workspace Guard] --> G
    N[Session Store] --> B
```

**Key architectural principles:**

1. **Composition root pattern** — All dependencies are constructed in `bootstrap.ts` and injected downwards. No module-level singletons.
2. **Typed error taxonomy** — Every failure is an `AresError` with a stable machine-readable `code`, an actionable `hint`, and a `retryable` flag.
3. **Workspace confinement** — All filesystem operations pass through `WorkspaceGuard`, which enforces symlink-aware path containment.
4. **Tiered permission system** — Tool calls are classified by risk (`read` / `write` / `execute` / `destructive`) and approved accordingly.
5. **Provable loop termination** — The agent loop has hard iteration ceilings, stall detection, and bounded retries.

---

## Project Structure

```
ares/
├── src/
│   ├── index.ts              # Process entry point — error handlers + CLI dispatch
│   ├── globals.d.ts          # Build-time constant declarations (__ARES_VERSION__)
│   │
│   ├── domain/               # Core data models (no I/O, no dependencies on other layers)
│   │   ├── message.ts        # Conversation model: Message, ContentBlock, repair logic
│   │   ├── stream.ts         # Provider stream events (discriminated union)
│   │   ├── tool.ts           # Tool contract: ToolRisk, ToolResult, defineTool()
│   │   └── usage.ts          # Token accounting, cost estimation, formatting
│   │
│   ├── kernel/               # Infrastructure utilities (no domain knowledge)
│   │   ├── errors.ts         # AresError class, error taxonomy, factories
│   │   ├── logger.ts         # Structured logger with stderr + JSONL file sinks
│   │   ├── paths.ts          # XDG/macOS/Windows platform-aware directory layout
│   │   ├── async.ts          # Deferred, sleep, withTimeout, retry with jitter
│   │   ├── fs-atomic.ts      # Atomic file writes, safe JSON read/write
│   │   └── redact.ts         # Secret masking for logs and display
│   │
│   ├── config/               # Configuration management
│   │   ├── schema.ts         # Zod schema — single source of truth for all settings
│   │   ├── store.ts          # Persistence (atomic JSON at 0o600), validation
│   │   ├── service.ts        # Read/write service with caching and env overrides
│   │   └── index.ts          # Re-exports
│   │
│   ├── security/             # Security enforcement
│   │   ├── workspace.ts      # WorkspaceGuard — filesystem confinement with symlink checks
│   │   ├── command-policy.ts # Shell command risk classification (100+ rules)
│   │   ├── trust.ts          # Workspace trust store (first-use consent)
│   │   └── secret-scan.ts    # Credential detection in file content
│   │
│   ├── llm/                  # LLM provider abstraction
│   │   ├── provider.ts       # LLMProvider interface (stream + healthCheck)
│   │   ├── registry.ts       # Provider factory pattern — registration + creation
│   │   ├── http.ts           # Shared HTTP: timeouts, retry, classified errors, SSE
│   │   └── providers/
│   │       ├── bedrock.ts    # AWS Bedrock (ConverseStream API)
│   │       ├── ollama.ts     # Local Ollama + Ollama Cloud (both via /api/chat)
│   │       └── gateway.ts    # Generic HTTP gateway (OpenAI-compatible SSE)
│   │
│   ├── agent/                # The agentic reasoning engine
│   │   ├── loop.ts           # AgentLoop — the core iteration cycle
│   │   ├── context.ts        # ContextManager — window budgeting and compaction
│   │   ├── permissions.ts    # PermissionBroker — tiered approval system
│   │   ├── prompt.ts         # System prompt assembly (mode-specific + project instructions)
│   │   ├── tool-executor.ts  # ToolExecutor — cache, permission gate, dispatch
│   │   └── index.ts          # Re-exports
│   │
│   ├── tools/                # Built-in tool implementations
│   │   ├── registry.ts       # ToolRegistry — validated dispatch, timeouts, result bounding
│   │   ├── json-schema.ts    # Bidirectional Zod ↔ JSON Schema conversion
│   │   ├── index.ts          # Toolset assembly (createToolset)
│   │   ├── fs/
│   │   │   ├── read-file.ts  # read_file — binary detection, line numbers, paging
│   │   │   ├── write-file.ts # write_file + append_file — undo journal integration
│   │   │   ├── edit-file.ts  # edit_file — exact-string replace with diagnostics
│   │   │   ├── search.ts     # glob + grep tools
│   │   │   ├── diff.ts       # Unified diff generation
│   │   │   └── journal.ts    # ChangeJournal — undo stack for file modifications
│   │   ├── git/
│   │   │   └── git.ts        # git_status, git_diff, git_log, git_commit, git_branch
│   │   └── shell/
│   │       └── exec.ts       # execute_command — bounded output, env filtering, kill tree
│   │
│   ├── mcp/                  # Model Context Protocol integration
│   │   ├── manager.ts        # McpManager — parallel connect, tool adaptation, resync
│   │   ├── client.ts         # McpClient — initialize, paginated tool list, call
│   │   ├── protocol.ts       # Wire types (JSON-RPC 2.0)
│   │   └── stdio-transport.ts# Child process management for MCP servers
│   │
│   ├── session/              # Conversation persistence
│   │   ├── store.ts          # SessionStore — validated JSON, bounded persistence
│   │   ├── checkpoints.ts    # Named checkpoint save/restore
│   │   └── audit-log.ts      # Append-only audit trail (every turn logged)
│   │
│   ├── slash/                # In-chat command system
│   │   ├── types.ts          # SlashCommand interface, quote-aware parser, registry
│   │   └── builtins.ts       # 15 built-in commands (/help, /clear, /models, etc.)
│   │
│   └── cli/                  # CLI surface (Commander + Ink)
│       ├── program.ts        # Command registration, error boundary, exit codes
│       ├── bootstrap.ts      # Composition root — dependency construction + injection
│       ├── chat-controller.ts# Stateful session logic (outside React)
│       ├── commands/
│       │   ├── chat.ts       # Interactive session — trust check, Ink render
│       │   ├── run.ts        # One-shot mode — stdout output, stderr progress
│       │   ├── config.ts     # ares config subcommand
│       │   ├── doctor.ts     # ares doctor — connectivity + setup diagnostics
│       │   ├── mcp.ts        # ares mcp — add/remove/test servers
│       │   ├── models.ts     # ares models — list available models
│       │   └── ...
│       ├── render/
│       │   ├── theme.ts      # Color palette, terminal symbols, NO_COLOR support
│       │   ├── markdown.ts   # Terminal markdown rendering
│       │   └── banner.ts     # Startup banner
│       └── ui/
│           ├── App.tsx        # Root Ink component
│           ├── Transcript.tsx # Scrollback + live region
│           ├── Composer.tsx   # Input line with history + tab completion
│           ├── Header.tsx     # Provider/model/context status
│           ├── StatusLine.tsx # Token count + cost + undo depth
│           └── prompts.tsx    # Permission + form + select dialogs
│
├── tests/                    # Vitest test suite
├── package.json              # Dependencies, scripts, bin entry
├── tsconfig.json             # Strict TypeScript (every flag enabled)
├── tsup.config.ts            # Bundle config — single ESM output with shebang
└── vitest.config.ts          # Test configuration
```

---

## End-to-End Code Flow

### Entry Point to First Response

The complete path from `node dist/index.js` to the user seeing an AI response:

#### 1. Process Bootstrap (`src/index.ts`)

```typescript
process.on('unhandledRejection', (reason) => {
  process.stderr.write(
    `ARES hit an unexpected error: ${reason instanceof Error ? reason.message : String(reason)}\n` +
      'This is a bug. Re-run with --debug for details.\n',
  );
  process.exitCode = 1;
});

const exitCode = await runCli(process.argv.slice(2));
process.exitCode = exitCode;
```

The entry point is deliberately thin: it installs last-resort handlers for unhandled rejections and uncaught exceptions so the process never exits with a raw stack trace, then delegates to `runCli`. The EPIPE handler ensures `ares run ... | head` exits cleanly.

#### 2. CLI Dispatch (`src/cli/program.ts`)

```typescript
export async function runCli(argv: readonly string[]): Promise<number> {
  const program = new Command();
  // ... option/command registration ...
  program
    .command('chat', { isDefault: true })
    .action(async () => {
      await chatCommand(createAppContext(globals()));
    });
  // ...
  try {
    await program.parseAsync([...argv], { from: 'user' });
    return exitCode;
  } catch (error) {
    // ... error formatting ...
  }
}
```

Commander parses the arguments. `chat` is the default command (bare `ares` invocation). The `createAppContext(globals())` call constructs the `AppContext` — the first layer of dependency injection.

#### 3. Composition Root (`src/cli/bootstrap.ts`)

```typescript
export function createAppContext(options: GlobalOptions): AppContext {
  const logger = createLogger(loggerOptionsFromEnv({ ... }));
  const paths = resolveAppPaths();
  return {
    logger,
    config: createConfigService(createFileConfigStore(logger, paths.config), logger),
    trust: createTrustStore(logger),
    sessions: createSessionStore(logger),
    checkpoints: createCheckpointStore(logger),
    workspaceRoot: options.workspace ?? process.cwd(),
    options,
    version: __ARES_VERSION__,
  };
}
```

This creates a logger, config service, trust store, session store, and checkpoints store — all injected, never module-level singletons.

#### 4. Session Assembly (`buildAgentSession`)

```typescript
export async function buildAgentSession(options: BuildAgentOptions): Promise<AgentSession> {
  const config = await app.config.load();
  const guard = await WorkspaceGuard.create(app.workspaceRoot, config.security.confineToWorkspace);
  const provider = createProvider(config, logger);
  const journal = new ChangeJournal(...);
  const { registry } = createToolset({ config, guard, journal, logger });
  const mcp = new McpManager(registry, logger);
  const mcpReports = await mcp.connectAll(config);
  const permissions = new PermissionBroker({ ... });
  const executor = new ToolExecutor({ registry, permissions, ... });
  const contextManager = new ContextManager({ ... });
  const systemPrompt = buildSystemPrompt({ ... });
  const loop = new AgentLoop({ provider, registry, executor, contextManager, ... });
  return { loop, registry, provider, permissions, ... };
}
```

This is where the entire agent is assembled: workspace guard, LLM provider, tool registry, MCP server connections, permission broker, tool executor, context manager, system prompt, and the agent loop — all wired together.

#### 5. The Agent Loop (`src/agent/loop.ts`)

When the user sends a message, `ChatController.submit()` calls `session.loop.run(text, callbacks)`:

```typescript
async run(userInput: string, callbacks: AgentCallbacks): Promise<TurnOutcome> {
  this.#history.push(userText(userInput));
  return await this.#drive(controller.signal, callbacks);
}
```

The `#drive` method is the core iteration cycle:

```typescript
async #drive(signal: AbortSignal, callbacks: AgentCallbacks): Promise<TurnOutcome> {
  while (iteration < budget) {
    // 1. Stream a response from the LLM
    turn = await this.#streamTurn(signal, callbacks, tokenBudget);
    
    // 2. Record in history
    this.#history.push(assistantMessage(turn.content));
    
    // 3. If no tools requested → done
    if (turn.toolUses.length === 0) return outcome('completed');
    
    // 4. Execute tools
    const execution = await this.options.executor.run(turn.toolUses, toolContext, callbacks);
    this.#history.push(userMessage(...execution.results));
    
    // 5. Stall detection + budget extension
    // ... loop continues
  }
}
```

#### 6. Provider Streaming

The `#streamTurn` method calls `this.options.provider.stream(request)`, which returns an `AsyncGenerator<StreamEvent>`. Events are accumulated by a `TurnAccumulator`:

```typescript
for await (const event of stream) {
  callbacks.onStreamEvent(event);  // → UI updates (streaming text)
  accumulator.accept(event);       // → builds ContentBlocks
}
```

#### 7. Tool Execution (`src/agent/tool-executor.ts`)

For each tool call, the executor:
1. Checks the read cache
2. Requests permission via `PermissionBroker`
3. Dispatches to the registry, which validates input and runs the tool
4. Returns results that are pushed into the conversation history

#### 8. Return to Model

The tool results become a `user` message with `tool_result` blocks. The loop returns to step 1, sending the entire history (including results) back to the model.

---

## Component-by-Component Explanation

### Domain Layer (`src/domain/`)

#### `message.ts` — Conversation Model

The fundamental data structure of the system:

```typescript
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
  readonly toolName: string;
  readonly content: string;
  readonly isError: boolean;
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

export interface Message {
  readonly role: Role;
  readonly content: readonly ContentBlock[];
}
```

Key design decisions:
- No `'tool'` role — tool results are `tool_result` blocks inside `user` messages.
- `toolUseId` is required and validated (providers reject unpaired blocks).
- `repairTranscript()` synthesises placeholder results for interrupted tool calls, making session resumption safe.

#### `stream.ts` — Provider Stream Events

A discriminated union of events emitted during model streaming:

```typescript
export type StreamEvent =
  | TextDeltaEvent        // Partial text content
  | ToolUseStartEvent     // Beginning of a tool call
  | ToolUseDeltaEvent     // Partial JSON arguments
  | ToolUseEndEvent       // Tool call complete
  | MessageEndEvent;      // Stream finished (includes usage + stop reason)
```

Each variant carries only its own data — no optional fields. A provider that forgets a field fails at the type level.

#### `tool.ts` — Tool Contract

```typescript
export type ToolRisk = 'read' | 'write' | 'execute' | 'destructive';

export interface Tool<Schema extends z.ZodObject<z.ZodRawShape>> {
  readonly name: string;
  readonly description: string;
  readonly input: Schema;
  readonly risk: ToolRisk;
  readonly escalate?: (input: z.output<Schema>) => ToolRisk | undefined;
  readonly summarise?: (input: z.output<Schema>) => string;
  readonly execute: (input: z.output<Schema>, context: ToolContext) => Promise<ToolResult>;
}
```

`execute` receives **parsed, typed input** (not `Record<string, unknown>`). The `defineTool()` helper provides full type inference:

```typescript
const readFile = defineTool({
  name: 'read_file',
  input: z.object({ path: z.string() }),
  risk: 'read',
  async execute({ path }, ctx) { /* `path` is `string`, no cast */ }
});
```

#### `usage.ts` — Token Accounting

Tracks per-turn and cumulative token usage with explicit `measured` flags. Cost estimation uses a model-ID-based pricing table and returns `undefined` for unknown models rather than guessing.

---

### Kernel Layer (`src/kernel/`)

#### `errors.ts` — Error Taxonomy

```typescript
export type ErrorCode =
  | 'CONFIG_INVALID' | 'CONFIG_MISSING' | 'INVALID_ARGUMENT'
  | 'PROVIDER_UNAVAILABLE' | 'PROVIDER_AUTH' | 'PROVIDER_RATE_LIMIT' | ...
  | 'PATH_ESCAPE' | 'PERMISSION_DENIED' | 'WORKSPACE_UNTRUSTED'
  | 'AGENT_BUDGET_EXHAUSTED' | 'AGENT_ABORTED' | ...
  | 'INTERNAL';

export class AresError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly retryable: boolean;
  readonly context: Readonly<Record<string, unknown>>;
}
```

Every error that crosses a module boundary is an `AresError`. The `code` is used by retry logic (`retryable`), by the CLI for exit codes, and by the user-facing error formatter to show `hint` without a stack trace (unless `--debug`).

`toAresError(thrown)` normalises anything into this type, including `AbortError` / `TimeoutError` from `fetch`.

#### `async.ts` — Control Flow Primitives

- **`Deferred<T>`** — A promise with externally accessible `resolve` / `reject`.
- **`withDeadline(timeoutMs, signal)`** — Combines a timeout timer with an external signal into one `AbortSignal`.
- **`withTimeout(ms, task, label, signal)`** — Wraps any async task with a deadline.
- **`retry(operation, options)`** — Full-jitter exponential backoff. Respects `error.retryable`.

#### `logger.ts` — Structured Logging

Two sinks:
- **stderr** for console output above a threshold level.
- **JSONL file** for persistent debugging.

All messages pass through automatic redaction. File writes are serialised through a promise queue to prevent interleaving, and a write failure disables the file sink silently (never propagates into application flow).

#### `paths.ts` — Platform-Aware Directories

Resolves config/state/cache/logs paths per platform:
- macOS: `~/Library/Application Support/ares/`
- Linux: `~/.config/ares/`, `~/.local/state/ares/`, etc. (XDG)
- Windows: `%APPDATA%/ares/`
- Override: `ARES_HOME` env var

---

### Security Layer (`src/security/`)

#### `workspace.ts` — WorkspaceGuard

The single path-containment gate every filesystem tool passes through:

```typescript
export class WorkspaceGuard {
  async resolve(inputPath: string, base?: string): Promise<string> {
    const candidate = this.#toAbsolute(inputPath, base);
    if (!this.enforced) return candidate;
    if (!this.#containsLexically(candidate)) throw pathEscapeError(inputPath, this.root);
    const canonical = await this.#canonicalise(candidate);
    if (!this.#containsLexically(canonical)) throw pathEscapeError(inputPath, this.root);
    return candidate;
  }
}
```

The check is two-pass:
1. **Lexical check** — `relative(root, path)` must not start with `..`.
2. **Canonical check** — `realpath` on the deepest existing ancestor catches symlinks pointing outside.

For paths that don't exist yet (file creation), it walks up to the deepest existing directory, canonicalises that, and re-checks — so a symlinked directory pointing to `/etc` is caught even when creating new files inside it.

#### `command-policy.ts` — Shell Command Risk Classification

Over 50 regex rules classify commands into risk tiers with human-readable reasons:

```typescript
const RULES: readonly Rule[] = [
  { pattern: /\brm\s+(-\S*[rf]\S*\s+)+/, risk: 'destructive', reason: 'Recursive or forced file deletion' },
  { pattern: /\bgit\s+push\b/, risk: 'destructive', reason: 'Publishes commits to a remote' },
  { pattern: /\b(npm|pnpm|yarn)\s+(install|add|ci)\b/, risk: 'execute', reason: 'Installs packages' },
  // ...
];
```

Known read-only commands (`ls`, `git status`, `grep`, etc.) are auto-approved. Anything else defaults to `execute` (requires confirmation).

---

### LLM Layer (`src/llm/`)

#### Provider Interface

```typescript
export interface LLMProvider {
  readonly id: string;
  readonly model: string;
  readonly contextWindow: number;
  readonly reportsUsage: boolean;
  stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, undefined>;
  healthCheck(signal: AbortSignal): Promise<ProviderHealth>;
}
```

A single `stream()` method returning an async generator. No separate `chat()` method.

#### Bedrock Provider

Uses the AWS SDK's `ConverseStreamCommand`. Key implementation details:
- Abort signal is passed to the SDK for real cancellation.
- `metadata` event is consumed for authoritative token counts.
- Mid-stream faults (throttling, guardrail blocks) are typed errors from the SDK, not ignored.
- Error classification maps AWS exception names to actionable hints.

#### Ollama Provider

Shared class for both local Ollama and Ollama Cloud (difference: an `Authorization` header).
- Streams NDJSON from `/api/chat`.
- Includes a **fallback parser** that detects tool-call JSON embedded in text content (for models like Qwen2.5 that don't use the structured `tool_calls` field).
- Reports `done_reason: 'length'` as `max_tokens`, enabling the loop's truncation-retry path.

---

### Agent Layer (`src/agent/`)

#### `loop.ts` — AgentLoop

The most critical component. A single `#drive` method orchestrates:

1. **Model call** with context-fitted messages
2. **Truncation retry** — if the response is cut mid-tool-call, retry with doubled output budget (up to 2×)
3. **Empty response retry** — up to 3 attempts
4. **Tool execution** — batch dispatch through `ToolExecutor`
5. **Stall detection** — signature-based deduplication catches the model repeating itself
6. **Budget extension** — when making genuine progress near the limit, extends by `maxIterations * extensionRatio`
7. **Final answer request** — at budget exhaustion, asks the model to summarise with no tools

The loop has a **hard provider-call ceiling** independent of the iteration budget, so pathological retry cycles always terminate.

#### `context.ts` — ContextManager

Two-stage compaction when the transcript exceeds the context budget:

1. **Degrade old tool results** — shorten to 400 chars with a "re-fetch if needed" marker
2. **Evict whole exchanges** — from the front (keeping the first message), preserving `tool_use`/`tool_result` pairing

The budget is model-aware:
```typescript
const available = Math.max(1024,
  Math.floor(this.budget.contextWindow * this.budget.ratio)
  - overhead - this.budget.reservedForOutput
);
```

Where `overhead` includes the system prompt AND all tool schema declarations.

#### `permissions.ts` — PermissionBroker

```typescript
async authorise(toolName, input, risk, summary): Promise<PermissionDecision> {
  // Auto-approve if risk ≤ promptAbove
  if (RISK_ORDER[risk] <= RISK_ORDER[this.options.promptAbove]) return { allowed: true };
  
  // Config-level auto-approve (never covers destructive)
  if (this.#autoApprove.has(toolName) && risk !== 'destructive') return { allowed: true };
  
  // Session grant check (keyed by command shape, not just tool name)
  const key = grantKey(toolName, input);
  if (risk !== 'destructive' && this.#grants.has(key)) return { allowed: true };
  
  // Prompt the user
  const response = await this.options.prompter(request);
  // "always" for destructive is refused — can never be blanket-approved
}
```

The **grant key** for `execute_command` is the command *shape* (executable + first subcommand), not just the tool name. So approving `npm test` does not approve `npm publish`.

#### `tool-executor.ts` — ToolExecutor

Responsibilities:
1. **Read cache** — `read_file` results are cached within a turn, invalidated by writes or shell commands.
2. **Permission gate** — delegates to `PermissionBroker`.
3. **Validated dispatch** — calls `registry.execute()` which validates input via Zod.
4. **Observability** — emits `onToolStart` / `onToolFinish` callbacks for the UI.
5. **Abort handling** — interrupted tools still produce a result (error) to maintain transcript pairing.

---

### Tools Layer (`src/tools/`)

#### `registry.ts` — ToolRegistry

The registry enforces:
- **Unique names** — duplicate registration throws (MCP can't shadow built-ins)
- **Name format** — `/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/` (required by provider function-calling APIs)
- **Timeouts** — every tool call has a deadline via `withTimeout`
- **Result bounding** — oversized results are truncated (head 60% + tail 40%) with an explicit marker
- **Validated input** — Zod `safeParse` with field-by-field error messages fed back to the model

```typescript
async execute(name, rawInput, options): Promise<ToolResult> {
  const tool = this.#tools.get(name);
  const parsed = tool.input.safeParse(rawInput);
  if (!parsed.success) return fail(`Invalid arguments:\n${issues}`);
  const result = await withTimeout(timeoutMs, (signal) => tool.execute(parsed.data, context));
  return this.#bound(result, name);  // truncate if oversized
}
```

#### File Tools

- **`read_file`** — Binary detection (magic bytes + NUL scan), size guard before reading, 1-based line numbers in output, paging via `offset`.
- **`edit_file`** — Exact-string replacement. When the match fails, provides detailed diagnostics (indentation mismatch, CRLF vs LF, trailing whitespace, longest matching prefix with line number).
- **`write_file` / `append_file`** — Integrated with `ChangeJournal` for undo, secret scanning before write.

#### `shell/exec.ts` — execute_command

- **Process group kill** — uses `detached` + `process.kill(-pid, signal)` to kill the entire tree.
- **Bounded output** — `OutputBuffer` keeps head (40%) + tail (60%) and drops the middle.
- **Environment filtering** — sensitive env vars (`AWS_SECRET_*`, `*TOKEN*`, `*PASSWORD*`) are stripped unless the command is on a whitelist (`git`, `npm`, `aws`, etc.).
- **Non-interactive hints** — sets `GIT_TERMINAL_PROMPT=0`, `CI=1`, `PAGER=cat`.

#### Git Tools

Five tools: `git_status`, `git_diff`, `git_log`, `git_commit`, `git_branch`.
- All use `execFile` (not a shell) to prevent injection.
- `git_commit` validates that something is staged before committing.
- `git_branch` verifies via `refs/heads/<name>` to distinguish branches from tags.

---

### MCP Layer (`src/mcp/`)

#### McpManager

Connects configured MCP servers **in parallel** (startup is dominated by `npx` fetching). Adapts their tools into the tool registry with namespaced names (`<server>__<tool>`):

```typescript
#adapt(toolName, declaration, client, server): ErasedTool {
  const risk = deriveRisk(declaration, server.trusted);
  return {
    name: toolName,
    risk,
    execute: async (input) => {
      const result = await client.callTool(declaration.name, input);
      return result.isError ? fail(rendered) : ok(rendered);
    },
  };
}
```

Risk derivation:
- `annotations.destructiveHint === true` → `destructive`
- Server not trusted → `execute` (always prompts)
- Trusted + `readOnlyHint` → `read`
- Trusted otherwise → `write`

Handles `tools/list_changed` notifications for live tool re-synchronisation.

#### McpClient

JSON-RPC 2.0 over stdio with:
- Startup timeout
- Protocol version negotiation
- Paginated `tools/list` (follows `nextCursor`)
- Capability awareness (no `tools/list` if server doesn't declare `tools`)

---

### Session Layer (`src/session/`)

#### SessionStore

- Validated on read (Zod schema, not raw `JSON.parse` + cast)
- Atomic writes at `0o600`
- SHA-256 workspace ID (not a prefix of base64 — collision-free)
- Bounded: max 400 messages, max 4MB persisted

#### Checkpoints

Named snapshots of conversation state. Auto-saved after every completed turn with a slug derived from the user's message (`003-add-health-endpoint`). Manual save/restore via `/checkpoint`.

#### Audit Log

Append-only text file with machine-parseable `USAGE_LINE` entries:

```
USAGE_LINE model=claude-sonnet provider=bedrock in=1234 out=567 cost=$0.0052 tools=3 status=completed ms=4521
```

---

### CLI Layer (`src/cli/`)

#### ChatController

The stateful session manager, **deliberately outside React**. Exposes an immutable snapshot for the UI:

```typescript
export class ChatController {
  #committed: TranscriptEntry[] = [];   // finalized entries (scrollback)
  #live: TranscriptEntry[] = [];        // entries still changing (running tools)
  #streaming = '';                       // partial model response
  #busy = false;
  #pending: PendingPrompt | undefined;  // active permission/form dialog
  
  subscribe(listener: () => void): () => void { ... }
  snapshot(): ChatSnapshot { ... }
}
```

React is a pure view over `snapshot()` via `useSyncExternalStore`-style subscription. This makes the logic testable without rendering a terminal.

#### Ink UI

React components rendered with Ink:
- **App** — root, handles `Ctrl+C`
- **Transcript** — static (committed) + live (in-progress) regions
- **Composer** — input with history navigation + tab completion
- **Header** — provider/model/version
- **StatusLine** — tokens/cost/undo/context-fill
- **prompts.tsx** — permission dialogs, form fields, select menus

---

## Data Flow

### Request-to-Response Data Flow

```mermaid
sequenceDiagram
    participant User
    participant Controller as ChatController
    participant Loop as AgentLoop
    participant CM as ContextManager
    participant Provider as LLMProvider
    participant Executor as ToolExecutor
    participant Registry as ToolRegistry
    participant Tool as Tool Implementation

    User->>Controller: submit("fix the bug")
    Controller->>Loop: run("fix the bug", callbacks)
    Loop->>Loop: push userText to history
    Loop->>CM: fit(history, systemPrompt, tools)
    CM-->>Loop: fitted messages (possibly compacted)
    Loop->>Provider: stream(ChatRequest)
    Provider-->>Loop: TextDeltaEvent stream
    Provider-->>Loop: ToolUseStartEvent
    Provider-->>Loop: ToolUseDeltaEvent (JSON chunks)
    Provider-->>Loop: ToolUseEndEvent
    Provider-->>Loop: MessageEndEvent (usage)
    Loop->>Loop: push assistantMessage to history
    Loop->>Executor: run(toolUses, context, callbacks)
    Executor->>Executor: check read cache
    Executor->>Executor: authorise(permission broker)
    Executor->>Registry: execute(name, input, options)
    Registry->>Registry: safeParse input (Zod)
    Registry->>Tool: execute(parsedInput, context)
    Tool-->>Registry: ToolResult {content, isError, display}
    Registry-->>Executor: bounded result
    Executor-->>Loop: ExecutionSummary {results}
    Loop->>Loop: push userMessage(tool_results) to history
    Loop->>Loop: stall check + budget extension
    Note over Loop: Loop continues until no tools or budget exhausted
    Loop-->>Controller: TurnOutcome
    Controller->>Controller: persist session + auto-checkpoint
    Controller-->>User: rendered response
```

### Data Transformations

| Stage | Input | Output | Transformation |
|-------|-------|--------|---------------|
| User input | raw string | `Message` | Wrapped in `userText()` |
| Context fitting | `Message[]` | `Message[]` | Degrade old results, evict exchanges |
| Provider call | `Message[]` + system prompt + tools | `StreamEvent[]` | Wire-format conversion + streaming |
| Stream accumulation | `StreamEvent[]` | `ContentBlock[]` | `TurnAccumulator` assembles blocks |
| Tool execution | `ToolUseBlock` | `ToolResultBlock` | Validate → execute → bound |
| Persistence | `Message[]` | JSON file | Trim to 400 msgs / 4MB |

---

## Control Flow

### Agent Loop Termination Conditions

The loop terminates when:

1. **No tools requested** → `completed`
2. **User abort** (Esc) → `aborted` (partial output retained)
3. **Iteration budget exhausted** → requests a final text-only summary → `budget_exhausted`
4. **Stall detected** (same tool calls repeated N times) → `stalled`
5. **Provider error** (after retry exhaustion) → `failed`
6. **Provider call ceiling** (hard limit independent of iteration budget)

### Error Propagation

```
Tool throws → caught by registry → ToolResult{isError: true}
                                   ↓
                     Fed back to model as tool_result
                                   ↓
                     Model can adapt or report failure
```

Tools NEVER throw past the registry. This is critical: a throw would break `tool_use`/`tool_result` pairing and invalidate the next provider call.

### Async Cancellation Chain

```
User presses Esc
  → ChatController.interrupt()
    → session.loop.abort()
      → AbortController.abort()
        → provider stream: signal.aborted check in for-await
        → tool execution: signal passed to child process / fetch
        → remaining calls: produce "Interrupted" ToolResult
```

### Permission Flow

```mermaid
flowchart TD
    A[Tool call arrives] --> B{risk ≤ promptAbove?}
    B -->|yes| C[Auto-approve]
    B -->|no| D{In autoApprove list?}
    D -->|yes, not destructive| C
    D -->|no| E{Session grant exists?}
    E -->|yes, not destructive| C
    E -->|no| F[Prompt user]
    F --> G{User response}
    G -->|allow| C
    G -->|always| H{destructive?}
    H -->|yes| I[Allow once, refuse to persist]
    H -->|no| J[Record session grant]
    G -->|deny| K[Feed denial to model]
```

---

## API Flow (LLM Provider Interaction)

### Bedrock Converse API

Request construction:

```typescript
const command = new ConverseStreamCommand({
  modelId: this.model,
  messages: toBedrockMessages(request),     // → BedrockMessage[]
  system: [{ text: request.systemPrompt }],
  toolConfig: { tools: request.tools.map(toBedrockTool) },
  inferenceConfig: { maxTokens, temperature },
});
```

Response consumption:

```typescript
for await (const event of response.stream) {
  if (event.contentBlockStart?.start?.toolUse) yield toolUseStart(id, name);
  if (event.contentBlockDelta?.delta?.text) yield textDelta(text);
  if (event.contentBlockDelta?.delta?.toolUse?.input) yield toolUseDelta(id, json);
  if (event.contentBlockStop) yield toolUseEnd(id);
  if (event.messageStop) stopReason = mapStopReason(...);
  if (event.metadata?.usage) usage = { inputTokens, outputTokens };
  // Mid-stream faults: throttling, guardrails → typed errors
}
yield messageEnd(stopReason, usage);
```

### Ollama /api/chat

Request:

```json
{
  "model": "llama3.1",
  "messages": [...],
  "stream": true,
  "options": { "num_predict": 16384, "temperature": 0.6, "num_ctx": 32768 },
  "tools": [{ "type": "function", "function": { "name": "...", "parameters": {...} } }]
}
```

Response (NDJSON stream):

```json
{"message":{"content":"Let me read that file..."},"done":false}
{"message":{"tool_calls":[{"function":{"name":"read_file","arguments":{"path":"src/main.ts"}}}]},"done":false}
{"done":true,"done_reason":"stop","prompt_eval_count":1234,"eval_count":567}
```

The Ollama provider includes a fallback parser for models that embed tool calls as JSON in content text rather than using the structured `tool_calls` field.

---

## Configuration & Data Layer

### Configuration Schema (`src/config/schema.ts`)

A single Zod schema defines every setting with defaults, constraints, and descriptions:

```typescript
export const configSchema = z.object({
  provider: z.enum(['bedrock', 'ollama', 'ollama-cloud', 'gateway']).default('ollama'),
  bedrock: z.object({
    region: z.string().default('us-east-1'),
    model: z.string().default('us.anthropic.claude-sonnet-4-20250514-v1:0'),
    contextWindow: z.number().int().min(4096).max(2_000_000).default(200_000),
  }).strict(),
  agent: z.object({
    maxIterations: z.number().int().min(1).max(500).default(60),
    maxTokens: z.number().int().min(256).max(200_000).default(16_384),
    temperature: z.number().min(0).max(2).default(0.6),
    contextBudgetRatio: z.number().min(0.2).max(0.95).default(0.7),
    stallLimit: z.number().int().min(1).max(20).default(4),
  }).strict(),
  tools: z.object({
    timeoutMs: z.number().default(120_000),
    commandTimeoutMs: z.number().default(300_000),
    maxResultChars: z.number().default(30_000),
    autoApprove: z.array(z.string()).default([]),
    deny: z.array(z.string()).default([]),
  }).strict(),
  security: z.object({
    confineToWorkspace: z.boolean().default(true),
    requireWorkspaceTrust: z.boolean().default(true),
    warnOnSecretWrite: z.boolean().default(true),
  }).strict(),
  // ... + mcpServers, network, ui, integrations
}).strict();
```

`.strict()` on every object means typos are rejected immediately (`ares config set bedrok.region` → error with suggestion).

### Config Persistence

- Stored as partial JSON (only user-set keys). Defaults applied on read.
- Atomic writes (temp + rename) so a crash never leaves a truncated file.
- Mode `0o600` for credential protection.
- Lenient parsing at startup: invalid keys are dropped with a warning, not a crash.

### Environment Variable Overrides

```typescript
function applyEnvironmentOverrides(config: AresConfig): AresConfig {
  const useBedrock = process.env['ARES_CODE_USE_BEDROCK'];
  if (useBedrock === '1') result = { ...result, provider: 'bedrock' };
  
  const region = process.env['AWS_REGION'] ?? process.env['AWS_DEFAULT_REGION'];
  if (region) result = { ...result, bedrock: { ...result.bedrock, region } };
  
  return result;
}
```

---

## Error Handling and Logging

### Error Strategy

| Layer | Strategy |
|-------|----------|
| Tools | Never throw past registry; return `ToolResult{isError: true}` |
| Agent loop | Catch provider errors → `TurnOutcome{status: 'failed'}` |
| CLI commands | Catch everything → format with hint → exit code |
| Process | `unhandledRejection` / `uncaughtException` → stderr message + exit 1 |

### Retry Strategy

```typescript
export async function retry<T>(operation, options): Promise<T> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return await operation(attempt); }
    catch (thrown) {
      const error = toAresError(thrown);
      if (!isRetryable(error, attempt)) throw error;
      const backoff = Math.min(max, base * 2 ** (attempt - 1));
      const delay = Math.floor(Math.random() * backoff); // full jitter
      await sleep(delay, signal);
    }
  }
}
```

Full jitter prevents thundering-herd effects when multiple instances hit a rate limit.

### Logging Architecture

```typescript
class StructuredLogger {
  #emit(level, message, fields): void {
    const safeMessage = redactText(message);   // automatic secret masking
    const safeFields = redactValue(merged);
    
    if (toConsole) process.stderr.write(`[ares:${level}] ${safeMessage}\n`);
    if (toFile) sink.write(JSON.stringify({ ts, level, msg, ...safeFields }) + '\n');
  }
}
```

Key properties:
- All logging goes to **stderr** (never stdout — `ares run` uses stdout for model output).
- **JSONL file** for post-mortem debugging without `--debug`.
- **Automatic redaction** via pattern matching on known secret field names.
- **Serialised file writes** via a promise chain — no torn lines.
- **Self-disabling** — a broken file sink doesn't propagate errors.

---

## Dependencies and Integrations

### Core Dependencies

| Package | Purpose | Why chosen |
|---------|---------|-----------|
| `commander` 12.x | CLI argument parsing | Mature, type-safe, supports async actions |
| `zod` 3.23 | Schema validation | Used for config, tool inputs, session files |
| `ink` 5.x + `react` 18.x | Terminal UI | React component model for complex interactive UI |
| `chalk` 5.x | Terminal colors | ES module, respects NO_COLOR |
| `@aws-sdk/client-bedrock-runtime` | Bedrock API | Official AWS SDK for ConverseStream |
| `glob` 13.x | File pattern matching | Used by `glob` and `grep` tools |

### Build Tooling

| Tool | Purpose |
|------|---------|
| `tsup` | Single bundled ESM entry point (`dist/index.js`) with shebang |
| `typescript` 5.6 (strict) | Type checking with every strictness flag enabled |
| `vitest` | Unit testing |

### External Service Integrations

| Service | Transport | Auth |
|---------|-----------|------|
| AWS Bedrock | AWS SDK (SigV4) | IAM credential chain |
| Ollama (local) | HTTP NDJSON | None |
| Ollama Cloud | HTTP NDJSON | Bearer token |
| HTTP Gateway | SSE | Optional Bearer token |
| MCP Servers | stdio JSON-RPC 2.0 | N/A (local process) |

---

## Execution Examples

### Example 1: Interactive Chat — File Edit

User types: `"Fix the typo in src/utils.ts"`

1. `ChatController.submit("Fix the typo in src/utils.ts")`
2. Message appended to history: `{role: 'user', content: [{type: 'text', text: '...'}]}`
3. `AgentLoop.run()` calls `#drive()`
4. **Iteration 1:** Model receives history → responds with:
   - `TextBlock: "Let me read that file first."`
   - `ToolUseBlock: {name: 'read_file', input: {path: 'src/utils.ts'}}`
5. `ToolExecutor` checks: `read_file` risk = `read` ≤ `promptAbove` → auto-approved
6. `ToolRegistry.execute('read_file', {path: 'src/utils.ts'}, context)`
7. `WorkspaceGuard.resolve('src/utils.ts', cwd)` → `/home/user/project/src/utils.ts`
8. File content returned with line numbers → `ToolResult{content: "src/utils.ts (42 lines)\n 1│..."}`
9. Result pushed to history as `tool_result` block
10. **Iteration 2:** Model sees the file content → responds with:
    - `TextBlock: "I found the typo on line 7."`
    - `ToolUseBlock: {name: 'edit_file', input: {path: 'src/utils.ts', old_string: 'fucntion', new_string: 'function'}}`
11. `edit_file` risk = `write` > `promptAbove` ('read') → **permission prompt shown**
12. User approves → `ChangeJournal.record(path)` saves original → file written
13. Result: `"Edited src/utils.ts: +1 -1."`
14. **Iteration 3:** Model responds with text only (no tools) → loop exits with `completed`
15. `ChatController` persists session + creates auto-checkpoint

### Example 2: One-Shot Mode — `ares run`

```bash
ares run "list all TODO comments" --quiet
```

1. `runCommand(app, "list all TODO comments", {quiet: true})`
2. Trust check (skipped if already trusted)
3. `buildAgentSession({mode: 'oneshot', promptAbove: 'write'})` — writes auto-approved
4. Model receives the prompt → calls `grep` with pattern `TODO`
5. `grep` is risk `read` → auto-approved
6. Results fed back → model produces summary text → streamed to stdout
7. `TurnOutcome{status: 'completed'}` → exit code 0

### Example 3: Permission Denial

Model calls `execute_command({command: "rm -rf node_modules"})`.

1. `ToolRegistry.riskOf('execute_command', input)` → calls `escalate`
2. `assessCommand("rm -rf node_modules")` → matches `\brm\s+(-\S*[rf]\S*\s+)+/` → risk `destructive`, reason: "Recursive or forced file deletion"
3. `PermissionBroker.authorise(...)` → risk `destructive` > `promptAbove` → prompts user
4. User denies → `PermissionResponse{answer: 'deny', note: "use npm ci instead"}`
5. Tool result: `"The user denied this action and said: use npm ci instead"`
6. Model receives denial → adapts approach (uses `npm ci` instead)

---

## Sequence & Flow Diagrams

### Full Turn Lifecycle

```mermaid
sequenceDiagram
    participant U as User
    participant CC as ChatController
    participant AL as AgentLoop
    participant P as Provider
    participant TE as ToolExecutor
    participant PB as PermissionBroker
    participant TR as ToolRegistry
    participant T as Tool

    U->>CC: submit(text)
    CC->>CC: push to inputHistory
    CC->>CC: set busy=true
    CC->>AL: run(text, callbacks)
    
    loop Each Iteration
        AL->>AL: contextManager.fit(history)
        AL->>P: stream(ChatRequest)
        P-->>CC: onStreamEvent(text_delta) → UI update
        P-->>AL: message_end + tool_uses
        
        alt No tools
            AL-->>CC: TurnOutcome{completed}
        else Has tools
            AL->>TE: run(toolUses, context, callbacks)
            
            loop Each tool call
                TE->>TE: check read cache
                TE->>PB: authorise(name, input, risk)
                
                alt Approved
                    TE->>TR: execute(name, input, options)
                    TR->>TR: safeParse(input)
                    TR->>T: execute(parsed, context)
                    T-->>TR: ToolResult
                    TR-->>TE: bounded result
                else Denied
                    TE-->>TE: denial message as result
                end
                
                TE-->>CC: onToolFinish(event)
            end
            
            TE-->>AL: ExecutionSummary
            AL->>AL: push results to history
            AL->>AL: stall check
        end
    end
    
    CC->>CC: persist session
    CC->>CC: auto-checkpoint
    CC->>CC: set busy=false
    CC-->>U: rendered response
```

### Startup Sequence

```mermaid
sequenceDiagram
    participant Process
    participant CLI as program.ts
    participant Boot as bootstrap.ts
    participant Chat as chat.ts
    participant Trust as TrustStore
    participant MCP as McpManager
    participant Ink as Ink Renderer

    Process->>CLI: runCli(argv)
    CLI->>CLI: parse flags (--debug, --workspace, --no-mcp)
    CLI->>Boot: createAppContext(globals)
    Boot-->>CLI: AppContext
    CLI->>Chat: chatCommand(app)
    Chat->>Trust: ensureWorkspaceTrusted()
    
    alt Not trusted
        Trust->>Ink: renderTrustPrompt()
        Ink-->>Trust: user confirms
        Trust->>Trust: trust(workspace)
    end
    
    Chat->>Boot: buildAgentSession({mode: 'interactive'})
    Boot->>Boot: load config
    Boot->>Boot: create WorkspaceGuard
    Boot->>Boot: create LLMProvider
    Boot->>Boot: create ChangeJournal
    Boot->>Boot: createToolset (register built-ins)
    Boot->>MCP: connectAll(config) [parallel]
    MCP-->>Boot: ConnectionReport[]
    Boot->>Boot: create PermissionBroker
    Boot->>Boot: create ToolExecutor
    Boot->>Boot: create ContextManager
    Boot->>Boot: buildSystemPrompt
    Boot->>Boot: create AgentLoop
    Boot-->>Chat: AgentSession
    
    Chat->>Chat: create ChatController
    Chat->>Ink: render(App)
    Note over Ink: User sees the interactive UI
```

### Context Compaction

```mermaid
flowchart TD
    A[fit called with messages] --> B{tokens ≤ available?}
    B -->|yes| C[Return unchanged]
    B -->|no| D[Stage 1: Degrade old tool results]
    D --> E{tokens ≤ available?}
    E -->|yes| F[Return compacted]
    E -->|no| G[Stage 2: Evict whole exchanges from front]
    G --> H{tokens ≤ available?}
    H -->|yes| F
    H -->|no| I[Stage 3: Truncate recent window too]
    I --> J{still over?}
    J -->|yes| K[Log warning, return best effort]
    J -->|no| F
```

---

## Important Design Decisions

### 1. Composition Root vs. Module Singletons

**Decision:** All dependencies constructed in `bootstrap.ts` and injected.

**Rationale:** The previous codebase used module-level singletons (`loadConfig()`, `setConfigValue()`) imported by 20+ modules. This made tools untestable without touching the real user's config directory and prevented workspace confinement from being enforced (tools had no injected boundary to pass paths through).

### 2. Tool Results Never Throw

**Decision:** `ToolRegistry.execute()` catches all errors and returns `ToolResult{isError: true}`.

**Rationale:** The conversation transcript requires every `tool_use` block to have a matching `tool_result` block. If a tool throws past the registry, the transcript becomes invalid and the next provider call is rejected with an opaque 400 error.

### 3. Destructive Actions Cannot Be Blanket-Approved

**Decision:** `PermissionBroker` refuses to persist an "always" grant for `destructive` risk.

**Rationale:** The previous implementation's "always allow" for `execute_command` approved EVERY future shell command for the session, including `rm -rf`. That is an RCE primitive driven by a language model.

### 4. Grant Key Is Command Shape, Not Tool Name

**Decision:** For `execute_command`, the session grant key is `cmd:npm test` not `tool:execute_command`.

**Rationale:** Approving one `git commit` should not approve `git push`. The key captures the executable plus its first subcommand.

### 5. Single Provider Interface (Stream Only)

**Decision:** No separate `chat()` method; only `stream()`.

**Rationale:** Every call site used `stream()`. The separate `chat()` existed only for health checks and required each provider to maintain duplicate request-building and response-parsing paths with subtly different tool-call ID generation.

### 6. Context Budget Includes Fixed Overhead

**Decision:** System prompt + tool schema sizes are subtracted from the available budget.

**Rationale:** The previous implementation didn't count these. With 19+ tools, that's several thousand tokens of fixed overhead — making the budget systematically optimistic and causing silent truncation on small-context models.

### 7. Full-Jitter Exponential Backoff

**Decision:** `retry()` uses `random(0, min(cap, base * 2^attempt))`.

**Rationale:** Fixed backoff (`attempt * 1500`) causes thundering-herd effects when multiple instances hit a rate-limited endpoint simultaneously.

### 8. Read Cache Invalidated by Shell Commands

**Decision:** After a successful `execute_command`, the entire read cache is cleared.

**Rationale:** A shell command can change any file. The previous implementation only invalidated on `write_file`/`edit_file`/`append_file`, so the model could reason about pre-edit contents after a build script ran.

### 9. Transcript Repair on Resume

**Decision:** `repairTranscript()` synthesises placeholder results for interrupted tool calls.

**Rationale:** A session saved mid-tool-call has unpaired `tool_use` blocks. Restoring raw history made the next provider call fail with a validation error. Now the system adds `"Tool did not run: the previous session ended before this call completed."` results.

### 10. MCP Tools Namespaced

**Decision:** MCP tools are registered as `<server>__<tool>` (sanitised).

**Rationale:** An MCP server exposing `read_file` must not shadow the built-in. The registry also rejects duplicate names.

---

## Potential Issues and Improvements

### Current Issues

1. **No streaming cancellation for Ollama**
   The `httpRequest` passes an abort signal, but once a response body is being consumed via `readLines`, the actual HTTP connection may linger depending on the Ollama server's behaviour. The idle timeout is the real safety net here, not the abort signal on the body reader.

2. **Single-threaded tool execution**
   Tools are executed sequentially (not in parallel) even when independent. The model often requests 3-4 `read_file` calls at once; executing them concurrently would save time.

3. **No tool-result streaming**
   Large tool results (a big file read, a long grep output) are buffered entirely before being sent back. Streaming the result could reduce time-to-next-model-call.

4. **Config file is all-or-nothing**
   A corrupt MCP server entry invalidates the entire `mcpServers` section. The lenient parser drops keys, but a single bad server config can prevent all servers from loading.

5. **No conversation branching**
   Checkpoints support linear save/restore but not branching (try approach A, revert, try approach B while keeping both). This requires multiple named histories.

6. **Model-specific prompt tuning is absent**
   The system prompt is identical regardless of model capability. Smaller models (7B) would benefit from simpler instructions; larger models could handle more nuance.

### Improvement Opportunities

1. **Parallel tool execution**
   When multiple tool calls in a batch are independent (e.g., multiple `read_file` calls), they could be dispatched concurrently with a semaphore to limit parallelism.

2. **Prompt caching awareness**
   Bedrock and Anthropic support prompt caching. Keeping the tool schema block stable (already done via sorted specs) and prepending cache-break markers could reduce costs significantly on long conversations.

3. **Incremental context management**
   Instead of re-estimating the entire transcript's token count on every turn (O(n) on message count), maintain a running total and adjust incrementally.

4. **Plugin system for tools**
   Currently, new tools require editing `src/tools/index.ts`. A plugin directory (e.g., `~/.ares/tools/`) where tools are loaded from would allow user-defined tools without forking.

5. **Multi-model orchestration**
   Use a cheap/fast model for tool-selection (read operations, simple edits) and a more capable model for complex reasoning. The `switchModel` infrastructure exists but isn't automated.

6. **Structured output support**
   When providers support JSON mode / structured output, tool calls could be more reliable than the current streaming-JSON-assembly approach.

7. **Test coverage for providers**
   The provider layer would benefit from integration tests against local Ollama with a small model, validating the full stream → accumulator → history pipeline.

8. **Rate limit backpressure**
   When a provider returns `Retry-After`, the current behaviour retries after jitter regardless. Honouring the header would be more efficient.

9. **Workspace-relative MCP server CWD**
   MCP server `cwd` is currently an absolute path in config. Making it relative to the workspace root would make configs portable.

10. **Diff-based undo UI**
    The `/undo` command restores files but doesn't show what changed. Generating and displaying a reverse diff would help the user understand what was undone.
