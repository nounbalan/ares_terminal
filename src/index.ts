import { runCli } from './cli/program.js';

/**
 * Process entry point.
 *
 * Deliberately thin, and deliberately owning the last-resort handlers. The
 * previous entry point ended with a bare `program.parse()` over fire-and-forget
 * async actions, so any rejection inside a command surfaced as an unhandled
 * promise rejection — which on Node 20+ terminates the process with a stack
 * trace and no useful message, and skipped every cleanup path.
 */

// Node's default for an unhandled rejection is to crash with a raw stack trace.
// These handlers turn that into a readable message and a defined exit code,
// while still failing loudly — a swallowed crash would be worse.
process.on('unhandledRejection', (reason) => {
  process.stderr.write(
    `ARES hit an unexpected error: ${reason instanceof Error ? reason.message : String(reason)}\n` +
      'This is a bug. Re-run with --debug for details.\n',
  );
  process.exitCode = 1;
});

process.on('uncaughtException', (error) => {
  process.stderr.write(
    `ARES hit an unexpected error: ${error.message}\n` +
      'This is a bug. Re-run with --debug for details.\n',
  );
  process.exit(1);
});

// EPIPE is normal when stdout is piped into something that exits first
// (`ares run ... | head`). Crashing on it would be wrong.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
});

const exitCode = await runCli(process.argv.slice(2));
process.exitCode = exitCode;
