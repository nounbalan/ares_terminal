import type { ToolRisk } from '../domain/tool.js';

/**
 * Shell command risk classification.
 *
 * The previous `permissions.ts` was a flat list of 12 regexes returning a
 * boolean, and it was **never called from the agent loop** — `execute_command`
 * hardcoded `dangerous: true`, so every command got an identical prompt and the
 * regexes only affected an unused helper. The user therefore had no way to tell
 * `ls` apart from `rm -rf /` in the confirmation dialog.
 *
 * This module answers three questions instead of one:
 *  1. What risk tier is this command?
 *  2. *Why* — so the prompt can state the specific reason.
 *  3. Which commands are known-safe, so a read-only command doesn't interrupt.
 *
 * It is defence in depth, not a sandbox. Shell metacharacters make perfect
 * static analysis impossible (`e$'c'ho` is `echo`), so the design is:
 * classify confidently where we can, and treat *anything unrecognised* as
 * `execute` — requiring confirmation. It never fails open.
 */

export interface CommandAssessment {
  readonly risk: ToolRisk;
  /** Human-readable reasons, shown verbatim in the permission dialog. */
  readonly reasons: readonly string[];
  /** True when the command matched the read-only allow-list. */
  readonly readOnly: boolean;
}

/**
 * Commands with no side effects. Matched on the *first word of every segment*,
 * and only when no shell metacharacters that could chain something else are
 * present.
 */
const READ_ONLY_COMMANDS = new Set([
  'ls', 'dir', 'pwd', 'cd', 'echo', 'cat', 'head', 'tail', 'wc', 'file', 'stat',
  'which', 'where', 'type', 'whoami', 'hostname', 'date', 'uname', 'env', 'printenv',
  'find', 'grep', 'rg', 'ag', 'fd', 'tree', 'du', 'df', 'sort', 'uniq', 'cut', 'diff',
  'node', 'python', 'python3', 'ruby', 'go', 'java', // --version style probes
  'true', 'false', 'sleep', 'basename', 'dirname', 'realpath', 'readlink',
]);

/** Read-only git subcommands. Anything else in git is at least `write`. */
const READ_ONLY_GIT = new Set([
  'status', 'log', 'diff', 'show', 'branch', 'remote', 'config', 'rev-parse',
  'describe', 'blame', 'shortlog', 'ls-files', 'ls-remote', 'ls-tree', 'cat-file',
  'symbolic-ref', 'for-each-ref', 'reflog', 'stash',
]);

interface Rule {
  readonly pattern: RegExp;
  readonly risk: ToolRisk;
  readonly reason: string;
}

/**
 * Ordered rules; the highest matched risk wins and every matched reason is
 * reported. Written against a normalised command string (see `normalise`).
 */
const RULES: readonly Rule[] = [
  // ── Irreversible filesystem destruction ────────────────────────────────
  { pattern: /\brm\s+(-\S*[rf]\S*\s+)+/, risk: 'destructive', reason: 'Recursive or forced file deletion (rm -rf)' },
  { pattern: /\brm\s+.*\s+\/(\s|$)/, risk: 'destructive', reason: 'Deletion targeting the filesystem root' },
  { pattern: /\b(shred|srm)\b/, risk: 'destructive', reason: 'Secure deletion — unrecoverable' },
  { pattern: /\bmkfs(\.\w+)?\b/, risk: 'destructive', reason: 'Formats a filesystem' },
  { pattern: /\bdd\s+.*\bof=/, risk: 'destructive', reason: 'Raw block write (dd of=)' },
  { pattern: />\s*\/dev\/(sd|nvme|disk|hd)/, risk: 'destructive', reason: 'Writes directly to a block device' },
  { pattern: /\b(fdisk|parted|diskutil\s+erase)\b/, risk: 'destructive', reason: 'Partition table modification' },
  { pattern: /\bRemove-Item\b.*-Recurse.*-Force/i, risk: 'destructive', reason: 'Recursive forced deletion (PowerShell)' },
  { pattern: /\b(rd|rmdir)\s+\/s\b/i, risk: 'destructive', reason: 'Recursive directory removal (Windows)' },

  // ── Irreversible VCS operations ────────────────────────────────────────
  { pattern: /\bgit\s+push\b.*(--force\b|--force-with-lease\b|(^|\s)-f(\s|$))/, risk: 'destructive', reason: 'Force push — can discard remote history' },
  { pattern: /\bgit\s+reset\s+--hard\b/, risk: 'destructive', reason: 'Discards uncommitted work irrecoverably' },
  { pattern: /\bgit\s+clean\s+-\S*f/, risk: 'destructive', reason: 'Deletes untracked files' },
  { pattern: /\bgit\s+branch\s+-\S*D\b/, risk: 'destructive', reason: 'Force-deletes a branch' },
  { pattern: /\bgit\s+(checkout|restore)\s+(--\s|\.)/, risk: 'destructive', reason: 'Overwrites local changes' },
  { pattern: /\bgit\s+filter-(branch|repo)\b/, risk: 'destructive', reason: 'Rewrites repository history' },
  { pattern: /\bgit\s+push\b/, risk: 'destructive', reason: 'Publishes commits to a remote' },

  // ── Privilege escalation ───────────────────────────────────────────────
  { pattern: /(^|\s)(sudo|doas|runas)\s/, risk: 'destructive', reason: 'Runs with elevated privileges' },
  { pattern: /(^|\s)su\s/, risk: 'destructive', reason: 'Switches user' },
  { pattern: /\bchmod\s+(-\S+\s+)*(777|a\+rwx)\b/, risk: 'destructive', reason: 'Grants world-writable permissions' },
  { pattern: /\bchown\s+-\S*R/, risk: 'destructive', reason: 'Recursive ownership change' },

  // ── Remote code execution ──────────────────────────────────────────────
  { pattern: /\b(curl|wget|iwr|Invoke-WebRequest)\b[^|;&]*[|]\s*(ba|z|k|fi)?sh\b/i, risk: 'destructive', reason: 'Pipes downloaded content into a shell' },
  { pattern: /\b(curl|wget)\b[^|;&]*[|]\s*(sudo|python\d?|node|perl|ruby)\b/i, risk: 'destructive', reason: 'Pipes downloaded content into an interpreter' },
  { pattern: /\bIEX\b|\bInvoke-Expression\b/i, risk: 'destructive', reason: 'Evaluates a dynamically built command (PowerShell)' },
  { pattern: /\beval\s/, risk: 'execute', reason: 'Evaluates a dynamically built command' },

  // ── Credential / secret exposure ───────────────────────────────────────
  { pattern: /(\.ssh\/|\.aws\/credentials|\.npmrc|\.netrc|id_[re]sa|\.pem\b|\.env\b)/, risk: 'destructive', reason: 'Touches credential material' },
  { pattern: /\b(printenv|env|set)\b\s*[|>]/, risk: 'execute', reason: 'Exports the environment, which may contain secrets' },
  { pattern: /\bhistory\b/, risk: 'execute', reason: 'Reads shell history, which may contain secrets' },

  // ── System state ───────────────────────────────────────────────────────
  { pattern: /\b(shutdown|reboot|halt|poweroff)\b/, risk: 'destructive', reason: 'Shuts down or reboots the machine' },
  { pattern: /\b(kill|pkill|killall|taskkill)\b/, risk: 'execute', reason: 'Terminates processes' },
  { pattern: /\b(systemctl|service|launchctl|sc)\b/, risk: 'destructive', reason: 'Modifies system services' },
  { pattern: /\biptables\b|\bufw\b|\bnetsh\s+advfirewall\b/i, risk: 'destructive', reason: 'Modifies firewall rules' },
  { pattern: /\b(docker|podman)\s+(rm|rmi|system\s+prune|volume\s+rm)\b/, risk: 'destructive', reason: 'Deletes container resources' },
  { pattern: /\bkubectl\s+(delete|drain|cordon)\b/, risk: 'destructive', reason: 'Mutates a Kubernetes cluster' },
  { pattern: /\bterraform\s+(apply|destroy)\b/, risk: 'destructive', reason: 'Mutates live infrastructure' },
  { pattern: /\baws\s+\S+\s+(delete|terminate|remove)/, risk: 'destructive', reason: 'Deletes a cloud resource' },

  // ── Data stores ────────────────────────────────────────────────────────
  { pattern: /\b(drop|truncate)\s+(table|database|schema)\b/i, risk: 'destructive', reason: 'Destroys database objects' },
  { pattern: /\bdelete\s+from\b(?![\s\S]*\bwhere\b)/i, risk: 'destructive', reason: 'Unqualified DELETE — removes every row' },
  { pattern: /\bflushall\b|\bflushdb\b/i, risk: 'destructive', reason: 'Wipes a Redis database' },

  // ── Publishing ─────────────────────────────────────────────────────────
  { pattern: /\b(npm|pnpm|yarn)\s+(publish|unpublish|deprecate)\b/, risk: 'destructive', reason: 'Publishes to a package registry' },
  { pattern: /\b(gh|glab)\s+\w+\s+(create|merge|close|delete)\b/, risk: 'destructive', reason: 'Mutates a hosted repository' },
  { pattern: /\bpip\s+install\b/, risk: 'execute', reason: 'Installs packages, which can run arbitrary setup code' },
  { pattern: /\b(npm|pnpm|yarn)\s+(install|add|ci)\b/, risk: 'execute', reason: 'Installs packages, which can run lifecycle scripts' },

  // ── Long-running / backgrounded ────────────────────────────────────────
  { pattern: /(^|[^&])&\s*$/, risk: 'execute', reason: 'Backgrounds the process — it will be reaped when the tool returns' },
  { pattern: /\bnohup\b|\bdisown\b|\bscreen\b|\btmux\b/, risk: 'execute', reason: 'Attempts to detach a process' },
];

/** Shell syntax that can chain, substitute, or redirect. */
const CHAINING = /[;&|`$(){}<>]|\|\||&&|\$\(|\n|\r/;

export function assessCommand(rawCommand: string): CommandAssessment {
  const command = normalise(rawCommand);
  const reasons: string[] = [];
  let risk: ToolRisk = 'execute';

  for (const rule of RULES) {
    if (rule.pattern.test(command)) {
      reasons.push(rule.reason);
      if (rankOf(rule.risk) > rankOf(risk)) risk = rule.risk;
    }
  }

  if (reasons.length > 0) {
    return { risk, reasons, readOnly: false };
  }

  if (isDefinitelyReadOnly(rawCommand)) {
    return { risk: 'read', reasons: [], readOnly: true };
  }

  return {
    risk: 'execute',
    reasons: ['Runs an arbitrary shell command'],
    readOnly: false,
  };
}

/**
 * Conservative read-only detection.
 *
 * Requires: no chaining/substitution/redirection metacharacters at all, and the
 * command word is on the allow-list (with git subcommand checking). Any doubt
 * returns false, which means "ask the user".
 */
function isDefinitelyReadOnly(rawCommand: string): boolean {
  const command = rawCommand.trim();
  if (command === '' || CHAINING.test(command)) return false;

  const tokens = command.split(/\s+/);
  const head = tokens[0];
  if (head === undefined) return false;

  // Reject env-var prefixes (`FOO=bar cmd`) and absolute/relative script paths:
  // `./deploy.sh` is not read-only just because we can't see inside it.
  if (head.includes('=') || head.includes('/') || head.includes('\\')) return false;

  const name = head.toLowerCase();
  if (name === 'git') {
    const subcommand = tokens.find((token, index) => index > 0 && !token.startsWith('-'));
    return subcommand !== undefined && READ_ONLY_GIT.has(subcommand.toLowerCase());
  }

  if (!READ_ONLY_COMMANDS.has(name)) return false;

  // Interpreters are only read-only for version/help probes — `python x.py`
  // runs arbitrary code.
  if (['node', 'python', 'python3', 'ruby', 'go', 'java'].includes(name)) {
    return tokens.slice(1).every((token) => /^-{1,2}(v|version|h|help)$/i.test(token));
  }

  // `find` can execute via -exec / -delete.
  if (name === 'find') {
    return !tokens.some((token) => /^-(exec|execdir|delete|ok|okdir|fprint)/.test(token));
  }

  return true;
}

/**
 * Normalise for matching: lowercase, collapse whitespace, and strip quotes so
 * `rm "-rf"` and `git push --force` match the same way `rm -rf` does. Quote
 * stripping is a matching aid only — it never affects what gets executed.
 */
function normalise(command: string): string {
  return command
    .replace(/["']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function rankOf(risk: ToolRisk): number {
  return { read: 0, write: 1, execute: 2, destructive: 3 }[risk];
}
