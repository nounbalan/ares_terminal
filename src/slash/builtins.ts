import { relative, join } from 'node:path';
import { buildSystemPrompt } from '../agent/prompt.js';
import { coerceConfigValue, PROVIDER_IDS, type AresConfig, type ProviderId } from '../config/index.js';
import { RISK_ORDER } from '../domain/tool.js';
import { estimateCost, formatTokens } from '../domain/usage.js';
import { formatUserError } from '../kernel/errors.js';
import { resolveAppPaths } from '../kernel/paths.js';
import { maskSecret } from '../kernel/redact.js';
import { createProvider, describeProviders } from '../llm/registry.js';
import { listBedrockModels, contextWindowForModel } from '../llm/providers/bedrock-models.js';
import { workspaceId } from '../security/trust.js';
import { SlashRegistry, type SlashCommand, type SlashContext } from './types.js';

/**
 * Built-in slash commands.
 *
 * All of them, including the ones that manipulate conversation state, live here
 * — the previous split between a registry and hardcoded branches in the React
 * component meant `/help` could not see half the commands that existed.
 */

const help: SlashCommand = {
  name: 'help',
  aliases: ['?'],
  summary: 'List the available commands',
  usage: '/help',
  async execute(context) {
    const lines = ['**Commands**', ''];
    for (const command of registry.list()) {
      lines.push(`- \`/${command.name}\` — ${command.summary}`);
    }
    lines.push(
      '',
      '**Keys**',
      '',
      '- `Esc` interrupt the current turn, or cancel a prompt',
      '- `Ctrl+Z` undo the last group of file changes',
      '- `Ctrl+C` exit',
      '- `Tab` complete a slash command',
      '- `↑`/`↓` recall previous input',
    );
    context.print(lines.join('\n'));
  },
};

const clear: SlashCommand = {
  name: 'clear',
  summary: 'Start a fresh conversation and discard the saved session',
  usage: '/clear',
  async execute(context) {
    context.session.loop.clearHistory();
    await context.app.sessions.clear(context.session.guard.root);
    context.resetTranscript();
    context.notice('Conversation cleared.');
  },
};

const compact: SlashCommand = {
  name: 'compact',
  summary: 'Drop older messages to free context, keeping recent work',
  usage: '/compact [keep]',
  async execute(context) {
    const requested = Number.parseInt(context.argv[0] ?? '', 10);
    const keep = Number.isFinite(requested) && requested > 1 ? requested : 6;
    const removed = context.session.loop.compactHistory(keep);
    context.notice(
      removed === 0
        ? `Nothing to compact — the conversation is already ${context.session.loop.history.length} messages.`
        : `Dropped ${removed} older message(s); kept the most recent ${context.session.loop.history.length}.`,
    );
  },
};

const resume: SlashCommand = {
  name: 'resume',
  summary: 'Reload the previous conversation for this workspace',
  usage: '/resume',
  async execute(context) {
    const saved = await context.app.sessions.load(context.session.guard.root);
    if (!saved || saved.messages.length === 0) {
      context.notice('No saved session for this workspace.');
      return;
    }
    context.session.loop.setHistory(saved.messages);
    context.notice(
      `Resumed ${saved.messages.length} message(s) from ${new Date(saved.updatedAt).toLocaleString()}. Older content is trimmed automatically if it does not fit.`,
    );
  },
};

const usage: SlashCommand = {
  name: 'usage',
  aliases: ['cost'],
  summary: 'Show token usage and context utilisation',
  usage: '/usage',
  async execute(context) {
    const account = context.session.loop; // history is used for the size estimate
    const tokens = context.session.contextManager.estimateTranscriptTokens(account.history);
    const overhead = context.session.contextManager.overheadTokens(
      context.session.systemPrompt,
      context.session.registry.specs(),
    );
    const window = context.session.provider.contextWindow;
    const utilisation = context.session.contextManager.utilisation(
      tokens + overhead,
      context.session.systemPrompt,
      context.session.registry.specs(),
    );

    const lines = [
      '**Context**',
      '',
      '```',
      `model             ${context.session.provider.model}`,
      `context window    ${formatTokens(window)} tokens`,
      `transcript        ${formatTokens(tokens)} tokens (${account.history.length} messages)`,
      `prompt overhead   ${formatTokens(overhead)} tokens (system prompt + ${context.session.registry.names().length} tool schemas)`,
      `utilisation       ${Math.round(utilisation * 100)}% of the usable budget`,
      '```',
      '',
      'Token counts for the transcript are estimated from character length. Per-turn figures reported by the provider appear in the status line.',
    ];
    context.print(lines.join('\n'));
  },
};

const tools: SlashCommand = {
  name: 'tools',
  summary: 'List the tools available in this session',
  usage: '/tools',
  async execute(context) {
    const grouped = new Map<string, string[]>();
    for (const tool of context.session.registry.list()) {
      const bucket = grouped.get(tool.risk) ?? [];
      bucket.push(tool.name);
      grouped.set(tool.risk, bucket);
    }
    const order = Object.keys(RISK_ORDER) as (keyof typeof RISK_ORDER)[];
    const lines = ['**Tools**', ''];
    for (const risk of order) {
      const names = grouped.get(risk);
      if (!names || names.length === 0) continue;
      lines.push(`- **${risk}**: ${names.sort().join(', ')}`);
    }
    const mcp = context.session.mcpReports;
    if (mcp.length > 0) {
      lines.push('', '**MCP servers**', '');
      for (const report of mcp) {
        lines.push(
          `- \`${report.name}\` — ${report.connected ? `${report.toolCount} tool(s), ${report.detail}` : `not connected: ${report.detail}`}`,
        );
      }
    }
    context.print(lines.join('\n'));
  },
};

const provider: SlashCommand = {
  name: 'provider',
  aliases: ['changeprovider', 'model'],
  summary: 'Switch the active LLM provider',
  usage: '/provider [bedrock|ollama|ollama-cloud|gateway]',
  async execute(context) {
    const config = await context.app.config.load();
    const requested = context.argv[0]?.toLowerCase();

    let target: ProviderId | undefined;
    if (requested !== undefined) {
      if (!(PROVIDER_IDS as readonly string[]).includes(requested)) {
        context.error(`Unknown provider "${requested}". Available: ${PROVIDER_IDS.join(', ')}.`);
        return;
      }
      target = requested as ProviderId;
    } else {
      const options = describeProviders(config).map((entry) => ({
        key: entry.id,
        label: `${entry.label}${entry.active ? ' (current)' : ''}`,
        detail: entry.ready ? entry.detail : `not configured — ${entry.detail}`,
      }));
      const chosen = await context.select('Select a provider', options, `Current: ${config.provider}`);
      target = chosen.key as ProviderId;
    }

    if (target === config.provider) {
      context.notice(`Already using ${target}.`);
      return;
    }
    await context.app.config.set('provider', target);
    // Live-swap: reload config and create a new provider instance
    try {
      const newConfig = await context.app.config.reload();
      const newProvider = createProvider(newConfig, context.app.logger);
      const newPrompt = buildSystemPrompt({
        mode: 'interactive',
        workspaceRoot: context.session.guard.root,
        providerLabel: newProvider.id,
        model: newProvider.model,
        availableTools: context.session.registry.names(),
      });
      context.session.switchModel(newProvider, newPrompt);
      context.notice(`Switched to ${target} (${newProvider.model}). Next message uses the new provider.`);
    } catch (error) {
      context.notice(
        `Provider set to ${target} but could not activate now: ${error instanceof Error ? error.message : String(error)}. It will apply on next restart.`,
      );
    }
  },
};

const configCommand: SlashCommand = {
  name: 'config',
  summary: 'View or change configuration, including credentials',
  usage: '/config [view | set <key> <value> | jira | github | azure]',
  async execute(context) {
    const action = context.argv[0]?.toLowerCase();

    if (action === undefined) {
      const chosen = await context.select(
        'What would you like to configure?',
        [
          { key: 'view', label: 'View current configuration' },
          { key: 'jira', label: 'Jira credentials' },
          { key: 'github', label: 'GitHub token' },
          { key: 'azure', label: 'Azure DevOps credentials' },
        ],
        'Credentials are stored with file mode 0600',
      );
      await runConfigTarget(context, chosen.key);
      return;
    }

    if (action === 'set') {
      const key = context.argv[1];
      const value = context.argv.slice(2).join(' ');
      if (key === undefined || value === '') {
        context.error('Usage: /config set <key> <value>');
        return;
      }
      try {
        await context.app.config.set(key, coerceConfigValue(key, value));
        context.notice(`Set ${key}.`);
      } catch (error) {
        context.error(formatUserError(error));
      }
      return;
    }

    await runConfigTarget(context, action);
  },
};

async function runConfigTarget(context: SlashContext, target: string): Promise<void> {
  const config = await context.app.config.load();

  if (target === 'view') {
    const snapshot = await context.app.config.redactedSnapshot();
    context.print(['**Configuration**', '', '```json', JSON.stringify(snapshot, null, 2), '```'].join('\n'));
    return;
  }

  if (target === 'jira') {
    const answers = await context.form('Jira', [
      { key: 'baseUrl', label: 'Jira URL', hint: 'e.g. https://your-org.atlassian.net', optional: true },
      { key: 'email', label: 'Account email', optional: true },
      { key: 'token', label: 'API token', hint: 'id.atlassian.com/manage/api-tokens', secret: true, optional: true },
      { key: 'defaultProject', label: 'Default project key', hint: 'e.g. ENG', optional: true },
    ]);
    for (const [field, value] of Object.entries(answers)) {
      if (value !== '') await context.app.config.set(`jira.${field}`, value);
    }
    context.notice('Jira configured.');
    return;
  }

  if (target === 'github') {
    const answers = await context.form('GitHub', [
      { key: 'token', label: 'Personal access token', hint: 'needs the repo scope', secret: true },
    ]);
    if (answers['token'] !== undefined && answers['token'] !== '') {
      await context.app.config.set('github.token', answers['token']);
      context.notice(`GitHub token saved (${maskSecret(answers['token'])}).`);
    }
    return;
  }

  if (target === 'azure' || target === 'azuredevops') {
    const answers = await context.form('Azure DevOps', [
      { key: 'orgUrl', label: 'Organisation URL', hint: 'e.g. https://dev.azure.com/your-org' },
      { key: 'pat', label: 'Personal access token', hint: 'Code read/write + PR threads', secret: true },
    ]);
    if (answers['orgUrl'] !== undefined && answers['orgUrl'] !== '') {
      await context.app.config.set('azureDevOps.orgUrl', answers['orgUrl']);
    }
    if (answers['pat'] !== undefined && answers['pat'] !== '') {
      await context.app.config.set('azureDevOps.pat', answers['pat']);
    }
    context.notice('Azure DevOps configured.');
    return;
  }

  context.error(
    `Unknown target "${target}". Use /config view, /config set <key> <value>, or /config jira|github|azure.\nActive provider: ${config.provider}.`,
  );
}

const undo: SlashCommand = {
  name: 'undo',
  summary: 'Revert the last group of file changes',
  usage: '/undo',
  async execute(context) {
    const result = await context.session.journal.undo();
    if (!result) {
      context.notice('Nothing to undo.');
      return;
    }
    const parts: string[] = [];
    if (result.restored.length > 0) {
      parts.push(`restored ${result.restored.map((path) => display(context, path)).join(', ')}`);
    }
    if (result.deleted.length > 0) {
      parts.push(`deleted ${result.deleted.map((path) => display(context, path)).join(', ')}`);
    }
    context.notice(`Undid "${result.label}": ${parts.join('; ') || 'no changes'}.`);
    for (const failure of result.failed) {
      context.error(`Could not undo ${display(context, failure.path)}: ${failure.reason}`);
    }
  },
};

const permissions: SlashCommand = {
  name: 'permissions',
  summary: 'Show and reset the approvals granted this session',
  usage: '/permissions [reset]',
  async execute(context) {
    if (context.argv[0] === 'reset') {
      context.session.permissions.clearGrants();
      context.notice('Session approvals cleared. You will be asked again.');
      return;
    }
    const grants = context.session.permissions.grants();
    if (grants.length === 0) {
      context.notice('No approvals granted this session.');
      return;
    }
    context.print(
      [
        '**Approved for this session**',
        '',
        ...grants.map((grant) => `- \`${grant}\``),
        '',
        'Clear them with `/permissions reset`. Destructive actions are never remembered.',
      ].join('\n'),
    );
  },
};

const status: SlashCommand = {
  name: 'status',
  summary: 'Show session, provider and workspace details',
  usage: '/status',
  async execute(context) {
    const config = await context.app.config.load();
    const health = await context.session.provider.healthCheck(context.signal);
    const totals = context.session.loop.history.length;
    const cost = estimateCost(context.session.provider.model, { inputTokens: 0, outputTokens: 0 });

    context.print(
      [
        '**Session**',
        '',
        '```',
        `workspace         ${context.session.guard.root}`,
        `confinement       ${context.session.guard.enforced ? 'enforced' : 'DISABLED'}`,
        `provider          ${context.session.provider.id} (${health.ok ? 'reachable' : `unreachable: ${health.detail}`})`,
        `model             ${context.session.provider.model}`,
        `context window    ${formatTokens(context.session.provider.contextWindow)} tokens`,
        `pricing known     ${cost === undefined ? 'no — cost is not estimated' : 'yes'}`,
        `messages          ${totals}`,
        `tools             ${context.session.registry.names().length}`,
        `undo depth        ${context.session.journal.depth}`,
        `config file       ${context.app.config.storePath}`,
        `audit log         ${auditPathFor(context.session.guard.root)}`,
        `max iterations    ${config.agent.maxIterations}`,
        '```',
      ].join('\n'),
    );
  },
};

const models: SlashCommand = {
  name: 'models',
  aliases: ['model'],
  summary: 'List and switch models for the current provider',
  usage: '/models [model-id]',
  async execute(context) {
    const config = await context.app.config.load();
    const currentProvider = config.provider;
    const requestedModel = context.argv[0];

    // Direct model switch: /models <model-id>
    if (requestedModel !== undefined && requestedModel !== '') {
      const configKey = modelConfigKey(currentProvider);
      if (configKey === undefined) {
        context.error(`Provider "${currentProvider}" does not support model switching.`);
        return;
      }
      await context.app.config.set(configKey, requestedModel);
      if (currentProvider === 'bedrock') {
        await context.app.config.set('bedrock.contextWindow', contextWindowForModel(requestedModel));
      }
      await hotSwapModel(context, requestedModel);
      return;
    }

    // Interactive selection
    context.setStatus('Fetching models…');

    const modelOptions = await getModelsForProvider(currentProvider, config, context);
    if (modelOptions === undefined) return;

    if (modelOptions.length === 0) {
      context.error(`No models available for provider "${currentProvider}".`);
      return;
    }

    const currentModel = context.session.provider.model;
    const chosen = await context.select(
      `Select a model (${currentProvider})`,
      modelOptions,
      `Current: ${currentModel}`,
    );

    if (chosen.key === currentModel) {
      context.notice(`Already using ${currentModel}.`);
      return;
    }

    const configKey = modelConfigKey(currentProvider);
    if (configKey === undefined) return;

    await context.app.config.set(configKey, chosen.key);
    if (currentProvider === 'bedrock') {
      await context.app.config.set('bedrock.contextWindow', contextWindowForModel(chosen.key));
    }
    await hotSwapModel(context, chosen.key);
  },
};

/** Resolve the config key that holds the model id for each provider. */
function modelConfigKey(provider: ProviderId): string | undefined {
  switch (provider) {
    case 'bedrock': return 'bedrock.model';
    case 'ollama': return 'ollama.model';
    case 'ollama-cloud': return 'ollamaCloud.model';
    case 'gateway': return 'gateway.model';
    default: return undefined;
  }
}

/**
 * Hot-swap the model in the running session — no restart needed.
 * Reloads config, creates a new provider instance, and reconfigures the loop.
 */
async function hotSwapModel(context: SlashContext, modelId: string): Promise<void> {
  try {
    const config = await context.app.config.reload();
    const newProvider = createProvider(config, context.app.logger);
    const newPrompt = buildSystemPrompt({
      mode: 'interactive',
      workspaceRoot: context.session.guard.root,
      providerLabel: newProvider.id,
      model: newProvider.model,
      availableTools: context.session.registry.names(),
    });
    context.session.switchModel(newProvider, newPrompt);
    context.notice(`Switched to \`${modelId}\`. The next message will use this model.`);
  } catch (error) {
    context.error(
      `Model persisted but could not activate: ${error instanceof Error ? error.message : String(error)}. It will apply on next restart.`,
    );
  }
}

/** Fetch available models for the active provider. */
async function getModelsForProvider(
  provider: ProviderId,
  config: AresConfig,
  context: SlashContext,
): Promise<{ key: string; label: string; detail?: string }[] | undefined> {
  switch (provider) {
    case 'bedrock': {
      try {
        const bedrockModels = await listBedrockModels({
          region: config.bedrock.region,
          profile: config.bedrock.profile,
          logger: context.app.logger,
        });
        return bedrockModels.map((m) => ({
          key: m.modelId,
          label: m.name,
          detail: `${m.provider} · ${m.kind}`,
        }));
      } catch (error) {
        context.error(
          `Failed to list Bedrock models: ${error instanceof Error ? error.message : String(error)}` +
            `\nCheck your AWS credentials: aws sts get-caller-identity`,
        );
        return undefined;
      }
    }

    case 'ollama':
    case 'ollama-cloud': {
      // Ollama exposes its model list via /api/tags
      const baseUrl = provider === 'ollama' ? config.ollama.baseUrl : config.ollamaCloud.baseUrl;
      try {
        const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) {
          context.error(`Ollama returned HTTP ${response.status}. Is it running?`);
          return undefined;
        }
        const body = await response.json() as { models?: { name?: string; size?: number; modified_at?: string }[] };
        const ollamaModels = body.models ?? [];
        if (ollamaModels.length === 0) {
          context.error('No models pulled in Ollama. Run `ollama pull <model>` first.');
          return undefined;
        }
        return ollamaModels
          .filter((m): m is { name: string; size?: number; modified_at?: string } => typeof m.name === 'string')
          .map((m) => ({
            key: m.name,
            label: m.name,
            ...(m.size !== undefined ? { detail: `${(m.size / 1e9).toFixed(1)} GB` } : {}),
          }));
      } catch (error) {
        context.error(
          `Cannot reach Ollama at ${baseUrl}. ${error instanceof Error ? error.message : ''}` +
            `\nStart it with: ollama serve`,
        );
        return undefined;
      }
    }

    case 'gateway': {
      // Gateway doesn't have a standard model list endpoint
      context.notice(
        'The gateway provider has no model discovery. Set it directly:\n' +
          '  /models <model-id>\n' +
          '  or: ares config set gateway.model <model-id>',
      );
      return undefined;
    }

    default:
      return [];
  }
}

const checkpoint: SlashCommand = {
  name: 'checkpoint',
  aliases: ['save', 'cp'],
  summary: 'Save or restore a named conversation checkpoint',
  usage: '/checkpoint [save <name> | restore <name> | list | delete <name>]',
  async execute(context) {
    const action = context.argv[0]?.toLowerCase();
    const name = context.argv.slice(1).join(' ').trim() || context.argv[1];

    if (action === undefined || action === 'list') {
      const items = await context.app.checkpoints.list(context.session.guard.root);
      if (items.length === 0) {
        context.notice('No checkpoints saved yet. They are created automatically after each turn, or manually with `/checkpoint save <name>`.');
        return;
      }

      // Default: interactive picker for restore
      if (action === undefined) {
        const chosen = await context.select(
          'Checkpoints — select to restore',
          items.map((item) => ({
            key: item.name,
            label: `${item.name} (${item.messageCount} msgs)`,
            detail: new Date(item.createdAt).toLocaleString(),
          })),
          `${items.length} checkpoint(s) · Enter to restore · Esc to cancel`,
        );
        const messages = await context.app.checkpoints.restore(context.session.guard.root, chosen.key);
        if (!messages) {
          context.error(`Could not load "${chosen.key}".`);
          return;
        }
        context.session.loop.setHistory(messages);
        context.notice(`Restored "${chosen.key}" (${messages.length} messages).`);
        return;
      }

      // Explicit /checkpoint list — just print
      const lines = ['**Checkpoints**', ''];
      for (const item of items) {
        const date = new Date(item.createdAt).toLocaleString();
        lines.push(`- \`${item.name}\` — ${item.messageCount} messages, ${date}`);
      }
      lines.push('', '`/checkpoint restore <name>` or just `/checkpoint` to pick interactively.');
      context.print(lines.join('\n'));
      return;
    }

    if (action === 'save') {
      if (!name) {
        context.error('Usage: /checkpoint save <name>');
        return;
      }
      const messages = context.session.loop.history;
      if (messages.length === 0) {
        context.error('Nothing to save — the conversation is empty.');
        return;
      }
      await context.app.checkpoints.save(context.session.guard.root, name, messages, {
        provider: context.session.provider.id,
        model: context.session.provider.model,
      });
      context.notice(`Checkpoint "${name}" saved (${messages.length} messages).`);
      return;
    }

    if (action === 'restore') {
      if (!name) {
        // Interactive: show a picker
        const items = await context.app.checkpoints.list(context.session.guard.root);
        if (items.length === 0) {
          context.notice('No checkpoints to restore.');
          return;
        }
        const chosen = await context.select(
          'Restore a checkpoint',
          items.map((item) => ({
            key: item.name,
            label: item.name,
            detail: `${item.messageCount} msgs · ${new Date(item.createdAt).toLocaleString()}`,
          })),
        );
        const messages = await context.app.checkpoints.restore(context.session.guard.root, chosen.key);
        if (!messages) {
          context.error(`Checkpoint "${chosen.key}" could not be loaded.`);
          return;
        }
        context.session.loop.setHistory(messages);
        context.notice(`Restored checkpoint "${chosen.key}" (${messages.length} messages).`);
        return;
      }

      const messages = await context.app.checkpoints.restore(context.session.guard.root, name);
      if (!messages) {
        context.error(`Checkpoint "${name}" not found. Run /checkpoint list to see available ones.`);
        return;
      }
      context.session.loop.setHistory(messages);
      context.notice(`Restored checkpoint "${name}" (${messages.length} messages). The conversation is now at that point.`);
      return;
    }

    if (action === 'delete' || action === 'rm') {
      if (!name) {
        context.error('Usage: /checkpoint delete <name>');
        return;
      }
      const removed = await context.app.checkpoints.remove(context.session.guard.root, name);
      if (removed) context.notice(`Checkpoint "${name}" deleted.`);
      else context.error(`Checkpoint "${name}" not found.`);
      return;
    }

    context.error(`Unknown action "${action}". Use: save, restore, list, or delete.`);
  },
};

const exportChat: SlashCommand = {
  name: 'export',
  summary: 'Export the conversation to a markdown or JSON file',
  usage: '/export [path] [--json]',
  async execute(context) {
    const messages = context.session.loop.history;
    if (messages.length === 0) {
      context.error('Nothing to export — the conversation is empty.');
      return;
    }

    const asJson = context.argv.includes('--json');
    const pathArg = context.argv.find((a) => a !== '--json' && a !== '');
    const defaultName = asJson ? 'ares-chat-export.json' : 'ares-chat-export.md';
    const outputPath = pathArg ?? defaultName;

    const absolute = await context.session.guard.resolve(outputPath, context.session.guard.root);

    if (asJson) {
      const data = {
        exported: new Date().toISOString(),
        workspace: context.session.guard.root,
        provider: context.session.provider.id,
        model: context.session.provider.model,
        messageCount: messages.length,
        messages: messages.map((msg) => ({
          role: msg.role,
          content: msg.content.map((block) => {
            if (block.type === 'text') return { type: 'text', text: block.text };
            if (block.type === 'tool_use') return { type: 'tool_use', name: block.name, input: block.input };
            if (block.type === 'tool_result') return { type: 'tool_result', tool: block.toolName, content: block.content.slice(0, 2000), isError: block.isError };
            return block;
          }),
        })),
      };
      const { writeFile: fsWrite } = await import('node:fs/promises');
      await fsWrite(absolute, JSON.stringify(data, null, 2), 'utf8');
      context.notice(`Exported ${messages.length} messages as JSON to \`${outputPath}\`.`);
      return;
    }

    // Markdown export
    const lines: string[] = [
      `# ARES Chat Export`,
      '',
      `- **Date:** ${new Date().toISOString()}`,
      `- **Workspace:** ${context.session.guard.root}`,
      `- **Provider:** ${context.session.provider.id}`,
      `- **Model:** ${context.session.provider.model}`,
      `- **Messages:** ${messages.length}`,
      '',
      '---',
      '',
    ];

    for (const msg of messages) {
      if (msg.role === 'user') {
        lines.push(`## User`);
        lines.push('');
      } else {
        lines.push(`## Assistant`);
        lines.push('');
      }

      for (const block of msg.content) {
        if (block.type === 'text') {
          lines.push(block.text);
          lines.push('');
        } else if (block.type === 'tool_use') {
          lines.push(`> **Tool call:** \`${block.name}\``);
          const inputStr = JSON.stringify(block.input, null, 2);
          if (inputStr.length < 500) {
            lines.push('> ```json');
            lines.push(`> ${inputStr.split('\n').join('\n> ')}`);
            lines.push('> ```');
          } else {
            lines.push(`> (${inputStr.length} chars of input)`);
          }
          lines.push('');
        } else if (block.type === 'tool_result') {
          const label = block.isError ? '❌ Error' : '✔ Result';
          lines.push(`> **${label}** from \`${block.toolName}\``);
          const content = block.content.length > 1000
            ? `${block.content.slice(0, 1000)}\n… (truncated)`
            : block.content;
          lines.push(`> \`\`\``);
          lines.push(`> ${content.split('\n').join('\n> ')}`);
          lines.push(`> \`\`\``);
          lines.push('');
        }
      }

      lines.push('---');
      lines.push('');
    }

    const { writeFile: fsWrite } = await import('node:fs/promises');
    await fsWrite(absolute, lines.join('\n'), 'utf8');
    context.notice(`Exported ${messages.length} messages to \`${outputPath}\`.`);
  },
};

const quit: SlashCommand = {
  name: 'quit',
  aliases: ['exit'],
  summary: 'Exit ARES',
  usage: '/quit',
  async execute(context) {
    context.quit();
  },
};

function display(context: SlashContext, path: string): string {
  const rel = relative(context.session.guard.root, path);
  return rel === '' || rel.startsWith('..') ? path : rel;
}

function auditPathFor(workspace: string): string {
  return join(resolveAppPaths().state, 'sessions', `${workspaceId(workspace)}.audit.txt`);
}

export const registry = new SlashRegistry();
for (const command of [
  help,
  clear,
  compact,
  resume,
  usage,
  tools,
  models,
  provider,
  configCommand,
  checkpoint,
  exportChat,
  undo,
  permissions,
  status,
  quit,
]) {
  registry.register(command);
}

export function builtinCommands(): SlashRegistry {
  return registry;
}
