import { join } from 'node:path';
import { AgentLoop } from '../agent/loop.js';
import { ContextManager } from '../agent/context.js';
import { PermissionBroker, type PermissionPrompter } from '../agent/permissions.js';
import { buildSystemPrompt, loadProjectInstructions, type AgentMode } from '../agent/prompt.js';
import { ToolExecutor } from '../agent/tool-executor.js';
import {
  activeContextWindow,
  activeModel,
  createConfigService,
  createFileConfigStore,
  type AresConfig,
  type ConfigService,
} from '../config/index.js';
import type { ToolRisk } from '../domain/tool.js';
import { AresError } from '../kernel/errors.js';
import { createLogger, loggerOptionsFromEnv, type Logger } from '../kernel/logger.js';
import { resolveAppPaths } from '../kernel/paths.js';
import { createProvider } from '../llm/registry.js';
import type { LLMProvider } from '../llm/provider.js';
import { McpManager } from '../mcp/manager.js';
import { createTrustStore, type TrustStore } from '../security/trust.js';
import { WorkspaceGuard } from '../security/workspace.js';
import { createSessionStore, type SessionStore } from '../session/store.js';
import { ChangeJournal } from '../tools/fs/journal.js';
import { createToolset } from '../tools/index.js';
import type { ToolRegistry } from '../tools/registry.js';
import { createCheckpointStore, type CheckpointStore } from '../session/checkpoints.js';

/**
 * Composition root.
 *
 * Every dependency is constructed here and injected downwards. The previous
 * codebase had no such layer: `chat.ts` constructed a provider, a registry and
 * an MCP manager inline, and deeper modules (`tools/jira`, `core/credentials`,
 * `cli/update-check`) imported `loadConfig()` and `setConfigValue()` directly
 * from a module-level singleton. That made the tool layer impossible to test
 * without touching the real user's config directory, and it is why the workspace
 * guard could not have been retrofitted — tools had no injected boundary to pass
 * paths through.
 */

export interface GlobalOptions {
  /** Verbose console logging. */
  readonly debug?: boolean;
  /** Suppress non-essential console output. */
  readonly quiet?: boolean;
  /** Override the workspace root. */
  readonly workspace?: string;
  /** Skip loading MCP servers, for a faster or more isolated start. */
  readonly noMcp?: boolean;
}

/** Services available to every command. */
export interface AppContext {
  readonly logger: Logger;
  readonly config: ConfigService;
  readonly trust: TrustStore;
  readonly sessions: SessionStore;
  readonly checkpoints: CheckpointStore;
  readonly workspaceRoot: string;
  readonly options: GlobalOptions;
  readonly version: string;
}

export function createAppContext(options: GlobalOptions): AppContext {
  const logger = createLogger(
    loggerOptionsFromEnv({
      consoleLevel: options.debug === true ? 'debug' : options.quiet === true ? 'error' : 'warn',
    }),
  );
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

/** A fully assembled agent, ready to run turns. */
export interface AgentSession {
  readonly loop: AgentLoop;
  readonly registry: ToolRegistry;
  provider: LLMProvider;
  readonly permissions: PermissionBroker;
  readonly contextManager: ContextManager;
  readonly journal: ChangeJournal;
  readonly guard: WorkspaceGuard;
  readonly config: AresConfig;
  systemPrompt: string;
  readonly mcpReports: readonly { name: string; connected: boolean; toolCount: number; detail: string }[];
  /** Hot-swap the model without restarting the session. Clears context budget for the new window. */
  switchModel(provider: LLMProvider, systemPrompt: string): void;
  /** Release every resource: MCP processes, undo spill files, log buffers. */
  dispose(): Promise<void>;
}

export interface BuildAgentOptions {
  readonly app: AppContext;
  readonly mode: AgentMode;
  readonly prompter: PermissionPrompter;
  /** Highest risk tier that proceeds without asking. Defaults by mode. */
  readonly promptAbove?: ToolRisk;
  /** Extra system-prompt guidance for a workflow step. */
  readonly extraPrompt?: string;
}

export async function buildAgentSession(options: BuildAgentOptions): Promise<AgentSession> {
  const { app, mode } = options;
  const config = await app.config.load();
  const logger = app.logger;

  const guard = await WorkspaceGuard.create(app.workspaceRoot, config.security.confineToWorkspace);
  if (!guard.enforced) {
    // A deliberate, logged decision — never silent.
    logger.warn(
      'Workspace confinement is disabled (security.confineToWorkspace=false). File tools can reach the entire filesystem.',
    );
  }

  const provider = createProvider(config, logger);

  const journal = new ChangeJournal(
    logger.child({ component: 'undo' }),
    join(resolveAppPaths().cache, 'undo'),
  );
  const { registry } = createToolset({ config, guard, journal, logger });

  // MCP servers are attached after the built-ins, so a server can never shadow
  // a core tool (the registry also rejects duplicate names).
  const mcp = new McpManager(registry, logger.child({ component: 'mcp' }));
  const mcpReports =
    app.options.noMcp === true ? [] : await mcp.connectAll(config);

  const permissions = new PermissionBroker({
    autoApprove: config.tools.autoApprove,
    // Interactive sessions confirm anything that mutates the workspace.
    // One-shot and workflow modes auto-approve writes (there is nobody to ask)
    // but still confirm `execute` and `destructive` through the caller's
    // prompter, which is what makes unattended runs safe by default.
    promptAbove: options.promptAbove ?? (mode === 'interactive' ? 'read' : 'write'),
    prompter: options.prompter,
    logger: logger.child({ component: 'permissions' }),
  });

  const executor = new ToolExecutor({
    registry,
    permissions,
    logger: logger.child({ component: 'tools' }),
    commandTimeoutMs: config.tools.commandTimeoutMs,
  });

  const contextManager = new ContextManager(
    {
      contextWindow: activeContextWindow(config),
      ratio: config.agent.contextBudgetRatio,
      reservedForOutput: config.agent.maxTokens,
    },
    logger.child({ component: 'context' }),
  );

  const projectInstructions = await loadProjectInstructions(guard.root, logger);
  const systemPrompt = buildSystemPrompt({
    mode,
    workspaceRoot: guard.root,
    providerLabel: provider.id,
    model: provider.model,
    availableTools: registry.names(),
    ...(projectInstructions !== undefined ? { projectInstructions } : {}),
    ...(options.extraPrompt !== undefined ? { extra: options.extraPrompt } : {}),
  });

  const loop = new AgentLoop({
    provider,
    registry,
    executor,
    contextManager,
    logger: logger.child({ component: 'agent' }),
    systemPrompt,
    maxIterations: config.agent.maxIterations,
    maxTokens: config.agent.maxTokens,
    temperature: config.agent.temperature,
    stallLimit: config.agent.stallLimit,
    extensionRatio: config.agent.extensionRatio,
    maxExtensions: config.agent.maxExtensions,
    toolContext: { workspaceRoot: guard.root, cwd: guard.root, logger },
    toolTimeoutMs: config.tools.timeoutMs,
  });

  const session: AgentSession = {
    loop,
    registry,
    provider,
    permissions,
    contextManager,
    journal,
    guard,
    config,
    systemPrompt,
    mcpReports,
    switchModel(newProvider, newSystemPrompt): void {
      session.provider = newProvider;
      session.systemPrompt = newSystemPrompt;
      loop.reconfigure(newProvider, newSystemPrompt);
    },
    async dispose(): Promise<void> {
      // Ordered: stop external processes, then clean local state, then flush logs.
      await mcp.disconnectAll();
      await journal.dispose();
      await logger.flush();
    },
  };

  return session;
}

/**
 * Verify the workspace is trusted, prompting through `ask` if not.
 *
 * @throws AresError when the user declines.
 */
export async function ensureWorkspaceTrusted(
  app: AppContext,
  ask: (workspace: string) => Promise<boolean>,
): Promise<void> {
  const config = await app.config.load();
  if (!config.security.requireWorkspaceTrust) return;

  const guard = await WorkspaceGuard.create(app.workspaceRoot, false);
  if (await app.trust.isTrusted(guard.root)) return;

  if (!(await ask(guard.root))) {
    throw new AresError('Workspace not trusted.', {
      code: 'WORKSPACE_UNTRUSTED',
      hint: 'ARES will not read, write or execute anything here. Start it in a directory you trust.',
    });
  }
  await app.trust.trust(guard.root);
}

/** Resolve the display label and model for the active provider without connecting. */
export function describeActive(config: AresConfig): { provider: string; model: string; contextWindow: number } {
  return {
    provider: config.provider,
    model: activeModel(config),
    contextWindow: activeContextWindow(config),
  };
}
