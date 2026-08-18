import { coerceConfigValue, configKeyPaths } from '../../config/index.js';
import { invalidArgument } from '../../kernel/errors.js';
import { isSensitiveKey, maskSecret } from '../../kernel/redact.js';
import type { AppContext } from '../bootstrap.js';
import { createPalette, resolveColorEnabled, SYMBOLS } from '../render/theme.js';

/**
 * `ares config` — inspect and change settings.
 *
 * Improvements over the previous version:
 *  - **Secrets are masked in `list`.** It printed the entire config store as raw
 *    JSON, so `ares config list` echoed the user's Jira token, GitHub PAT and
 *    Azure PAT to the terminal — and into any CI log or shared screen.
 *  - **Unknown keys are rejected with a suggestion**, rather than silently stored
 *    and ignored.
 *  - **Values are coerced against the schema**, so `agent.maxTokens 8192` stores a
 *    number and `github.owner 123` stores a string. The old `JSON.parse` with a
 *    string fallback got both wrong.
 *  - **`unset` and `keys` exist**, so a credential can actually be removed and the
 *    valid key set is discoverable.
 */
export async function configCommand(
  app: AppContext,
  action: string | undefined,
  key: string | undefined,
  value: readonly string[],
): Promise<number> {
  const palette = createPalette(resolveColorEnabled('auto'));
  const write = (text: string): void => {
    process.stdout.write(`${text}\n`);
  };

  switch (action) {
    case undefined:
    case 'list': {
      const snapshot = await app.config.redactedSnapshot();
      write(JSON.stringify(snapshot, null, 2));
      write('');
      write(palette.dim(`Stored at ${app.config.storePath} (mode 0600). Credentials shown masked.`));
      return 0;
    }

    case 'keys': {
      for (const path of configKeyPaths()) write(path);
      return 0;
    }

    case 'get': {
      if (key === undefined) throw invalidArgument('Usage: ares config get <key>');
      const current = await app.config.get(key);
      if (current === undefined) {
        write(palette.dim('(not set)'));
        return 0;
      }
      // A `get` of a credential still masks: the common reason to run it is
      // "is this configured?", and the common context is a shared screen.
      if (isSensitiveKey(key) && typeof current === 'string') {
        write(maskSecret(current));
        write(palette.dim(`Read the raw value from ${app.config.storePath} if you need it.`));
        return 0;
      }
      write(typeof current === 'string' ? current : JSON.stringify(current, null, 2));
      return 0;
    }

    case 'set': {
      if (key === undefined || value.length === 0) {
        throw invalidArgument(
          'Usage: ares config set <key> <value>',
          'Run `ares config keys` to list valid keys.',
        );
      }
      const raw = value.join(' ');
      await app.config.set(key, coerceConfigValue(key, raw));
      write(
        `${palette.success(SYMBOLS.check)} ${key} = ${isSensitiveKey(key) ? maskSecret(raw) : raw}`,
      );
      return 0;
    }

    case 'unset': {
      if (key === undefined) throw invalidArgument('Usage: ares config unset <key>');
      await app.config.unset(key);
      write(`${palette.success(SYMBOLS.check)} ${key} removed; the default applies again.`);
      return 0;
    }

    case 'path': {
      write(app.config.storePath);
      return 0;
    }

    case 'reset': {
      await app.config.reset();
      write(`${palette.success(SYMBOLS.check)} Configuration reset to defaults.`);
      return 0;
    }

    default:
      throw invalidArgument(
        `Unknown config action "${action}".`,
        'Available: list, get, set, unset, keys, path, reset.',
      );
  }
}
