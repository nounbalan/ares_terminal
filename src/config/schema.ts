import { z } from 'zod';

/**
 * Configuration schema — the single source of truth for every setting.
 *
 * Design notes:
 *
 * - **No secrets have defaults.** `apiKey`/`token`/`pat` are all optional with
 *   no fallback, so a missing credential fails loudly at the point of use with
 *   a hint, instead of silently sending an empty `Authorization` header.
 *
 * - **No hardcoded third-party endpoint.** The previous schema defaulted
 *   `proxyUrl` to a specific private Cloudflare Worker, so a fresh install
 *   would send prompts to someone else's infrastructure. `gateway.baseUrl` has
 *   no default and the provider refuses to start without it.
 *
 * - **Timeouts and limits are configurable, not magic numbers** buried in four
 *   different files.
 *
 * - **`strict()` on every object.** A typo in `ares config set bedrok.region`
 *   is rejected rather than silently stored and ignored forever.
 */

export const PROVIDER_IDS = ['bedrock', 'ollama', 'ollama-cloud', 'gateway'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** Reject `javascript:`/`file:` and other non-HTTP schemes for user-set URLs. */
const httpUrl = (label: string) =>
  z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) => {
        try {
          const url = new URL(value);
          return url.protocol === 'http:' || url.protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: `${label} must be a valid http(s) URL` },
    )
    // Trailing slashes cause double-slash paths against every API here.
    .transform((value) => value.replace(/\/+$/, ''));

const bedrockSchema = z
  .object({
    region: z.string().trim().min(1).default('us-east-1'),
    /** Named AWS profile. Omit to use the default credential chain. */
    profile: z.string().trim().min(1).optional(),
    model: z.string().trim().min(1).default('us.anthropic.claude-sonnet-4-20250514-v1:0'),
    /** Model context window in tokens, used for the context budget. */
    contextWindow: z.number().int().min(4096).max(2_000_000).default(200_000),
    /**
     * When true, prompt the user to select from available models on first use.
     * Once a model is chosen it is persisted and this has no further effect.
     */
    promptModelSelection: z.boolean().default(false),
  })
  .strict();

const ollamaSchema = z
  .object({
    baseUrl: httpUrl('ollama.baseUrl').default('http://localhost:11434'),
    model: z.string().trim().min(1).default('llama3.1'),
    /**
     * Ollama's own default is ~4k, which silently truncates prompts and was the
     * root cause of the "model returned an empty response" class of bugs.
     */
    numCtx: z.number().int().min(2048).max(2_000_000).default(32_768),
  })
  .strict();

const ollamaCloudSchema = z
  .object({
    baseUrl: httpUrl('ollamaCloud.baseUrl').default('https://ollama.com'),
    apiKey: z.string().trim().min(1).optional(),
    model: z.string().trim().min(1).default('gpt-oss:120b-cloud'),
    numCtx: z.number().int().min(2048).max(2_000_000).default(65_536),
  })
  .strict();

const gatewaySchema = z
  .object({
    /** No default: a gateway is infrastructure you must own and point at. */
    baseUrl: httpUrl('gateway.baseUrl').optional(),
    apiKey: z.string().trim().min(1).optional(),
    model: z.string().trim().min(1).optional(),
    contextWindow: z.number().int().min(4096).max(2_000_000).default(200_000),
  })
  .strict();

const jiraSchema = z
  .object({
    baseUrl: httpUrl('jira.baseUrl').optional(),
    /** Atlassian account email. Present ⇒ Basic auth; absent ⇒ Bearer. */
    email: z.string().trim().email().optional(),
    token: z.string().trim().min(1).optional(),
    defaultProject: z.string().trim().regex(/^[A-Z][A-Z0-9_]*$/, 'Project key must be UPPERCASE').optional(),
  })
  .strict();

const githubSchema = z
  .object({
    token: z.string().trim().min(1).optional(),
    owner: z.string().trim().min(1).optional(),
    repo: z.string().trim().min(1).optional(),
    apiBaseUrl: httpUrl('github.apiBaseUrl').default('https://api.github.com'),
  })
  .strict();

const azureDevOpsSchema = z
  .object({
    orgUrl: httpUrl('azureDevOps.orgUrl').optional(),
    pat: z.string().trim().min(1).optional(),
  })
  .strict();

const mcpServerSchema = z
  .object({
    command: z.string().trim().min(1),
    args: z.array(z.string()).default([]),
    /**
     * Extra environment for the server process. ARES passes a *filtered* parent
     * environment plus these — see `mcp/stdio-transport.ts`.
     */
    env: z.record(z.string(), z.string()).default({}),
    cwd: z.string().trim().min(1).optional(),
    enabled: z.boolean().default(true),
    /**
     * Trusting a server auto-approves its tools at `read`/`write` risk.
     * Untrusted servers prompt, because an MCP tool is arbitrary remote code —
     * the previous adapter hardcoded `dangerous: false` for all of them.
     */
    trusted: z.boolean().default(false),
    startupTimeoutMs: z.number().int().min(1000).max(120_000).default(20_000),
  })
  .strict();

export type McpServerConfig = z.output<typeof mcpServerSchema>;

const agentSchema = z
  .object({
    /** Hard ceiling on tool-use rounds in a single turn. */
    maxIterations: z.number().int().min(1).max(500).default(60),
    /** Output tokens per model call. */
    maxTokens: z.number().int().min(256).max(200_000).default(16_384),
    temperature: z.number().min(0).max(2).default(0.6),
    /**
     * Fraction of the model's context window the transcript may occupy before
     * compaction kicks in. Leaves room for the system prompt, tool schemas and
     * the response.
     */
    contextBudgetRatio: z.number().min(0.2).max(0.95).default(0.7),
    /** Consecutive rounds with no new tool call before the loop gives up. */
    stallLimit: z.number().int().min(1).max(20).default(4),
    /**
     * Extra iterations granted when the agent is still making genuine progress
     * at the budget limit, as a fraction of `maxIterations`, and how many times
     * that may happen. Bounded, unlike the previous unbounded auto-extension.
     */
    extensionRatio: z.number().min(0).max(1).default(0.5),
    maxExtensions: z.number().int().min(0).max(20).default(4),
  })
  .strict();

const toolsSchema = z
  .object({
    /** Per-tool-call deadline. Shell commands have their own, lower ceiling. */
    timeoutMs: z.number().int().min(1000).max(3_600_000).default(120_000),
    /** Ceiling for `execute_command`. */
    commandTimeoutMs: z.number().int().min(1000).max(3_600_000).default(300_000),
    /** Max characters of a tool result handed to the model. */
    maxResultChars: z.number().int().min(1000).max(500_000).default(30_000),
    /** Tool names auto-approved for the session, e.g. `["git_status"]`. */
    autoApprove: z.array(z.string()).default([]),
    /** Deny-list evaluated before anything else; `execute` blocks all shell use. */
    deny: z.array(z.string()).default([]),
  })
  .strict();

const networkSchema = z
  .object({
    requestTimeoutMs: z.number().int().min(1000).max(600_000).default(120_000),
    streamIdleTimeoutMs: z.number().int().min(1000).max(600_000).default(90_000),
    retryAttempts: z.number().int().min(1).max(10).default(3),
  })
  .strict();

const securitySchema = z
  .object({
    /**
     * Confine all filesystem tools to the workspace root. Disabling this is a
     * deliberate, logged decision — off by default is not an option.
     */
    confineToWorkspace: z.boolean().default(true),
    /** Require the trust prompt on first use of a directory. */
    requireWorkspaceTrust: z.boolean().default(true),
    /** Warn when a file about to be written looks like it contains a secret. */
    warnOnSecretWrite: z.boolean().default(true),
  })
  .strict();

const uiSchema = z
  .object({
    /** `auto` follows NO_COLOR / TTY detection. */
    color: z.enum(['auto', 'always', 'never']).default('auto'),
    showBanner: z.boolean().default(true),
    /** Emit plain text instead of the Ink UI — for CI and dumb terminals. */
    plain: z.boolean().default(false),
  })
  .strict();

export const configSchema = z
  .object({
    provider: z.enum(PROVIDER_IDS).default('ollama'),
    bedrock: bedrockSchema.default({}),
    ollama: ollamaSchema.default({}),
    ollamaCloud: ollamaCloudSchema.default({}),
    gateway: gatewaySchema.default({}),

    jira: jiraSchema.default({}),
    github: githubSchema.default({}),
    azureDevOps: azureDevOpsSchema.default({}),

    mcpServers: z.record(z.string(), mcpServerSchema).default({}),

    agent: agentSchema.default({}),
    tools: toolsSchema.default({}),
    network: networkSchema.default({}),
    security: securitySchema.default({}),
    ui: uiSchema.default({}),

    /** Directory clones land in for workflow git operations. */
    workspacesDir: z.string().trim().min(1).optional(),
  })
  .strict();

export type AresConfig = z.output<typeof configSchema>;

/** Default config, useful for tests and for `ares config list --defaults`. */
export function defaultConfig(): AresConfig {
  return configSchema.parse({});
}

/**
 * Every settable dotted key, for `ares config set` validation and completion.
 * Derived from the schema so it can never drift out of date.
 */
export function configKeyPaths(): readonly string[] {
  return collectPaths(configSchema, '');
}

function collectPaths(schema: z.ZodTypeAny, prefix: string): string[] {
  const unwrapped = unwrap(schema);
  if (unwrapped instanceof z.ZodObject) {
    const paths: string[] = [];
    for (const [key, value] of Object.entries(unwrapped.shape as z.ZodRawShape)) {
      paths.push(...collectPaths(value as z.ZodTypeAny, prefix === '' ? key : `${prefix}.${key}`));
    }
    return paths;
  }
  if (unwrapped instanceof z.ZodRecord) {
    // Record keys are user-chosen (`mcpServers.<name>`); expose the container.
    return prefix === '' ? [] : [`${prefix}.<name>`];
  }
  return prefix === '' ? [] : [prefix];
}

function unwrap(schema: z.ZodTypeAny): z.ZodTypeAny {
  let current = schema;
  for (let depth = 0; depth < 10; depth++) {
    if (current instanceof z.ZodDefault) current = current.removeDefault() as z.ZodTypeAny;
    else if (current instanceof z.ZodOptional) current = current.unwrap() as z.ZodTypeAny;
    else if (current instanceof z.ZodNullable) current = current.unwrap() as z.ZodTypeAny;
    else return current;
  }
  return current;
}

/** Resolve the model id for the active provider. */
export function activeModel(config: AresConfig): string {
  switch (config.provider) {
    case 'bedrock':
      return config.bedrock.model;
    case 'ollama':
      return config.ollama.model;
    case 'ollama-cloud':
      return config.ollamaCloud.model;
    case 'gateway':
      return config.gateway.model ?? 'gateway-default';
  }
}

/** Resolve the context window (tokens) for the active provider. */
export function activeContextWindow(config: AresConfig): number {
  switch (config.provider) {
    case 'bedrock':
      return config.bedrock.contextWindow;
    case 'ollama':
      return config.ollama.numCtx;
    case 'ollama-cloud':
      return config.ollamaCloud.numCtx;
    case 'gateway':
      return config.gateway.contextWindow;
  }
}
