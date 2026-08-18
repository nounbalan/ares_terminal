import { Command, CommanderError } from 'commander';
import { formatUserError, toAresError } from '../kernel/errors.js';
import { createAppContext, type GlobalOptions } from './bootstrap.js';
import { chatCommand } from './commands/chat.js';
import { configCommand } from './commands/config.js';
import { doctorCommand } from './commands/doctor.js';
import { mcpCommand } from './commands/mcp.js';
import { runCommand } from './commands/run.js';
import { createPalette, resolveColorEnabled } from './render/theme.js';

/**
 * CLI surface.
 *
 * Structural changes from the previous `cli/index.ts`:
 *
 * - **Exit codes are meaningful.** Every action returns a code and the process
 *   exits with it. Before, `program.parse()` ran fire-and-forget async actions:
 *   a rejected promise became an unhandled rejection, and `ares run` exited 0
 *   even when the turn failed — so it could not be used in a script or CI.
 *
 * - **Errors are presented, not thrown.** A single boundary formats an
 *   `AresError` with its hint, and prints a stack trace only under `--debug`.
 *
 * - **Global flags are parsed before any command runs**, so `--debug` affects
 *   startup logging rather than only the command body.
 *
 * - **The default action is explicit.** The previous file registered
 *   `program.action(chatCommand)` *and* a `chat` subcommand, so bare `ares`
 *   worked by accident and `ares --help` did not mention it.
 */

export async function runCli(argv: readonly string[]): Promise<number> {
  const program = new Command();
  let exitCode = 0;

  program
    .name('ares')
    .description('ARES — Autonomous Reasoning & Execution System')
    .version(__ARES_VERSION__, '-v, --version', 'Print the version and exit')
    .option('--debug', 'Verbose diagnostics on stderr')
    .option('--quiet', 'Suppress non-essential output')
    .option('-C, --workspace <path>', 'Use this directory as the workspace root')
    .option('--no-mcp', 'Skip connecting MCP servers')
    .showHelpAfterError('(run `ares --help` for usage)')
    // Throw rather than call process.exit, so the boundary below controls exit.
    .exitOverride();

  const globals = (): GlobalOptions => {
    const options = program.opts<{
      debug?: boolean;
      quiet?: boolean;
      workspace?: string;
      mcp?: boolean;
    }>();
    return {
      ...(options.debug === true ? { debug: true } : {}),
      ...(options.quiet === true ? { quiet: true } : {}),
      ...(options.workspace !== undefined ? { workspace: options.workspace } : {}),
      // Commander maps `--no-mcp` to `mcp: false`.
      ...(options.mcp === false ? { noMcp: true } : {}),
    };
  };

  program
    .command('chat', { isDefault: true })
    .description('Start an interactive session (default)')
    .action(async () => {
      await chatCommand(createAppContext(globals()));
    });

  program
    .command('run')
    .description('Execute a single prompt and exit')
    .argument('<prompt>', 'What you want ARES to do')
    .option('--allow-commands', 'Permit shell command execution without asking')
    .option('--allow-destructive', 'Permit irreversible actions without asking (implies --allow-commands)')
    .option('--quiet', 'Print only the final answer')
    .action(
      async (
        prompt: string,
        options: { allowCommands?: boolean; allowDestructive?: boolean; quiet?: boolean },
      ) => {
        exitCode = await runCommand(createAppContext(globals()), prompt, {
          ...(options.allowCommands === true ? { allowCommands: true } : {}),
          ...(options.allowDestructive === true ? { allowDestructive: true } : {}),
          ...(options.quiet === true ? { quiet: true } : {}),
        });
      },
    );

  program
    .command('config')
    .description('Inspect and change configuration')
    .argument('[action]', 'list | get | set | unset | keys | path | reset')
    .argument('[key]', 'Configuration key, e.g. agent.maxTokens')
    .argument('[value...]', 'Value to set')
    .action(async (action: string | undefined, key: string | undefined, value: string[]) => {
      exitCode = await configCommand(createAppContext(globals()), action, key, value);
    });

  program
    .command('doctor')
    .description('Check the installation, provider connectivity and MCP servers')
    .action(async () => {
      exitCode = await doctorCommand(createAppContext(globals()));
    });

  program
    .command('mcp')
    .description('Manage Model Context Protocol servers')
    .argument('[action]', 'list | add | remove | enable | disable | env | test')
    .argument('[name]', 'Server name')
    .argument('[args...]', 'Command and arguments, or KEY=VALUE pairs')
    .action(async (action: string | undefined, name: string | undefined, args: string[]) => {
      exitCode = await mcpCommand(createAppContext(globals()), action, name, args);
    });

  program
    .command('models')
    .description('List available Bedrock models in your account')
    .action(async () => {
      const { modelsCommand } = await import('./commands/models.js');
      exitCode = await modelsCommand(createAppContext(globals()));
    });

  program.addHelpText(
    'after',
    `
Examples:
  ares                                    start an interactive session
  ares run "explain the auth flow"        one-shot question, answer on stdout
  ares run "add a health endpoint" --allow-commands
  ares doctor                             diagnose setup problems
  ares config set provider ollama         choose an LLM backend
  ares mcp add fs npx -y @modelcontextprotocol/server-filesystem .

First run:
  1. ares config set provider ollama      (or bedrock / ollama-cloud / gateway)
  2. ares doctor                          confirm it is reachable
  3. ares                                 start working
`,
  );

  try {
    await program.parseAsync([...argv], { from: 'user' });
    return exitCode;
  } catch (error) {
    // Commander throws for --help and --version, which are successful outcomes.
    if (error instanceof CommanderError) {
      if (error.code === 'commander.helpDisplayed' || error.code === 'commander.version') return 0;
      if (error.code === 'commander.help') return 0;
      return error.exitCode === 0 ? 0 : 1;
    }

    const palette = createPalette(resolveColorEnabled('auto', process.stderr));
    const debug = process.argv.includes('--debug');
    process.stderr.write(`${palette.error(formatUserError(error, { debug }))}\n`);
    const aresError = toAresError(error);
    // 130 is the conventional code for "interrupted", which scripts check for.
    return aresError.code === 'AGENT_ABORTED' ? 130 : 1;
  }
}
