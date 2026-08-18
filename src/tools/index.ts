import type { AresConfig } from '../config/schema.js';
import type { Logger } from '../kernel/logger.js';
import type { WorkspaceGuard } from '../security/workspace.js';
import { createEditFileTool } from './fs/edit-file.js';
import { ChangeJournal } from './fs/journal.js';
import { createReadFileTool } from './fs/read-file.js';
import { createGlobTool, createGrepTool } from './fs/search.js';
import { createAppendFileTool, createWriteFileTool, type WriteToolDeps } from './fs/write-file.js';
import { createGitTools } from './git/git.js';
import { ToolRegistry } from './registry.js';
import { createExecuteCommandTool } from './shell/exec.js';

/**
 * Built-in tool set assembly.
 *
 * Everything is constructed with explicit dependencies (workspace guard, undo
 * journal, config) rather than reaching for module-level singletons. That is
 * what makes the tools testable against a temp directory, and it is why the
 * workspace guard can be *enforced* — a tool cannot bypass it, because it has no
 * other way to turn a path into an absolute path.
 *
 * The previous `createDefaultRegistry()` took no arguments and registered 19
 * tools including Jira and Azure DevOps ones. Those integration tools were
 * always visible to the model even when no credentials existed, so a substantial
 * slice of every prompt's tool schema described tools that could only fail — and
 * the model would still try them. Integration tools are now registered only when
 * their integration is configured (see `createToolset`).
 */

export interface ToolsetDeps {
  readonly config: AresConfig;
  readonly guard: WorkspaceGuard;
  readonly journal: ChangeJournal;
  readonly logger: Logger;
}

export interface Toolset {
  readonly registry: ToolRegistry;
  readonly journal: ChangeJournal;
}

export function createToolset(deps: ToolsetDeps): Toolset {
  const { config, guard, journal, logger } = deps;

  const registry = new ToolRegistry({
    defaultTimeoutMs: config.tools.timeoutMs,
    maxResultChars: config.tools.maxResultChars,
    logger: logger.child({ component: 'tools' }),
  });

  const writeDeps: WriteToolDeps = {
    guard,
    journal,
    warnOnSecretWrite: config.security.warnOnSecretWrite,
  };

  registry.register(createReadFileTool(guard));
  registry.register(createWriteFileTool(writeDeps));
  registry.register(createEditFileTool(writeDeps));
  registry.register(createAppendFileTool(writeDeps));
  registry.register(createGlobTool(guard));
  registry.register(createGrepTool(guard));

  for (const tool of createGitTools(guard)) registry.registerErased(tool);

  // The deny-list is applied at assembly time, so a denied tool is never even
  // advertised to the model. Denying after the fact (the only option before)
  // meant the model repeatedly attempted a tool it could never use.
  const denied = new Set(config.tools.deny);
  if (!denied.has('execute_command')) {
    registry.register(
      createExecuteCommandTool({ guard, timeoutMs: config.tools.commandTimeoutMs }),
    );
  } else {
    logger.info('execute_command is denied by configuration; shell access is unavailable.');
  }

  for (const name of denied) {
    if (registry.unregister(name)) logger.debug('Tool denied by configuration.', { tool: name });
  }

  return { registry, journal };
}

export { ChangeJournal } from './fs/journal.js';
export { diffLines, type DiffSummary } from './fs/diff.js';
export { ToolRegistry } from './registry.js';
export { jsonSchemaToZod, zodToJsonSchema } from './json-schema.js';
