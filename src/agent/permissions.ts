import { RISK_ORDER, type ToolRisk } from '../domain/tool.js';
import type { Logger } from '../kernel/logger.js';
import { assessCommand } from '../security/command-policy.js';

/**
 * Permission decisions for tool calls.
 *
 * The previous logic lived inline in the agent loop as:
 *
 *     tool?.dangerous && !alwaysAllowed.has(name) && (tool.isDangerous?.(input) ?? true)
 *
 * with a single `Set<string>` of always-allowed *tool names*. Consequences:
 *
 * - **"Always allow" was far too broad.** Approving one `git commit` approved
 *   every future `git commit` — and approving one `execute_command` approved
 *   *every shell command for the rest of the session*, including `rm -rf`. That
 *   is the single most dangerous behaviour in the old codebase.
 * - **No risk tiers**, so an unavoidable prompt appeared for `git status`.
 * - **Reasons were never surfaced**; the dialog showed the raw input JSON.
 *
 * Here, grants are scoped: `always` for `execute_command` remembers the specific
 * *command shape*, not the tool. Destructive operations can never be blanket-
 * approved at all — they are confirmed every time, by design.
 */

export type PermissionAnswer = 'allow' | 'always' | 'deny';

export interface PermissionRequest {
  readonly toolName: string;
  readonly summary: string;
  readonly risk: ToolRisk;
  /** Specific reasons this needs review, from the command policy. */
  readonly reasons: readonly string[];
  readonly input: Readonly<Record<string, unknown>>;
}

export interface PermissionResponse {
  readonly answer: PermissionAnswer;
  /** Optional guidance the user typed alongside their choice. */
  readonly note?: string;
}

/** How the UI is asked for a decision. */
export type PermissionPrompter = (request: PermissionRequest) => Promise<PermissionResponse>;

export interface PermissionDecision {
  readonly allowed: boolean;
  /** Present when the user attached guidance to their approval. */
  readonly note?: string;
  /** Why it was denied, fed back to the model as the tool result. */
  readonly denialReason?: string;
}

export interface PermissionBrokerOptions {
  /** Tool names auto-approved from configuration. */
  readonly autoApprove: readonly string[];
  /** Highest risk tier that never prompts. */
  readonly promptAbove: ToolRisk;
  readonly prompter: PermissionPrompter;
  readonly logger: Logger;
}

export class PermissionBroker {
  /** Session grants, keyed by `grantKey`. */
  #grants = new Set<string>();
  #autoApprove: ReadonlySet<string>;

  constructor(private readonly options: PermissionBrokerOptions) {
    this.#autoApprove = new Set(options.autoApprove);
  }

  /**
   * Decide whether a call may proceed, prompting if necessary.
   *
   * @param risk  Effective risk from `ToolRegistry.riskOf`, already escalated.
   */
  async authorise(
    toolName: string,
    input: Readonly<Record<string, unknown>>,
    risk: ToolRisk,
    summary: string,
  ): Promise<PermissionDecision> {
    if (RISK_ORDER[risk] <= RISK_ORDER[this.options.promptAbove]) {
      return { allowed: true };
    }

    // Configuration-level auto-approval. Deliberately does *not* cover
    // `destructive`: putting `execute_command` in `tools.autoApprove` must not
    // silently authorise `rm -rf /`.
    if (this.#autoApprove.has(toolName) && risk !== 'destructive') {
      return { allowed: true };
    }

    const key = grantKey(toolName, input);
    if (risk !== 'destructive' && this.#grants.has(key)) {
      return { allowed: true };
    }

    const reasons = risk === 'destructive' || toolName === 'execute_command'
      ? describeReasons(toolName, input, risk)
      : [];

    const response = await this.options.prompter({
      toolName,
      summary,
      risk,
      reasons,
      input,
    });

    if (response.answer === 'deny') {
      this.options.logger.info('Tool call denied by the user.', { tool: toolName, risk });
      return {
        allowed: false,
        denialReason: response.note !== undefined && response.note !== ''
          ? `The user denied this action and said: ${response.note}`
          : 'The user denied this action. Do not retry it. Ask what they would like instead, or take a different approach.',
      };
    }

    if (response.answer === 'always') {
      if (risk === 'destructive') {
        // Refuse to remember a destructive grant. Allowing "always" here is how
        // an agent ends up force-pushing unattended.
        this.options.logger.warn('Refusing to persist an "always" grant for a destructive action.', {
          tool: toolName,
        });
      } else {
        this.#grants.add(key);
        this.options.logger.debug('Recorded a session permission grant.', { tool: toolName, key });
      }
    }

    return {
      allowed: true,
      ...(response.note !== undefined && response.note !== '' ? { note: response.note } : {}),
    };
  }

  /** Session grants, for display by `/permissions`. */
  grants(): readonly string[] {
    return [...this.#grants];
  }

  clearGrants(): void {
    this.#grants.clear();
  }
}

/**
 * The key an "always allow" grant is remembered under.
 *
 * For `execute_command` this is the *command shape* — the executable plus its
 * first subcommand — so approving `npm test` does not approve `npm publish`, and
 * approving `git status` does not approve `git push`. For other tools the tool
 * name is the right granularity, since their risk is bounded by their schema.
 */
function grantKey(toolName: string, input: Readonly<Record<string, unknown>>): string {
  if (toolName !== 'execute_command') return `tool:${toolName}`;
  const command = typeof input['command'] === 'string' ? input['command'] : '';
  return `cmd:${commandShape(command)}`;
}

function commandShape(command: string): string {
  const trimmed = command.trim();
  // Anything with shell chaining gets a unique key, so it can never be matched
  // by a previously approved simple command.
  if (/[;&|`$(){}<>]/.test(trimmed)) return `complex:${trimmed}`;
  const tokens = trimmed.split(/\s+/).filter((token) => token !== '');
  const head = tokens[0] ?? '';
  const sub = tokens.slice(1).find((token) => !token.startsWith('-'));
  return sub !== undefined ? `${head} ${sub}` : head;
}

function describeReasons(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  risk: ToolRisk,
): readonly string[] {
  if (toolName === 'execute_command' && typeof input['command'] === 'string') {
    const assessment = assessCommand(input['command']);
    if (assessment.reasons.length > 0) return assessment.reasons;
  }
  if (risk === 'destructive') return ['This action is hard or impossible to undo'];
  return [];
}
