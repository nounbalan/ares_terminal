import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Application directory layout.
 *
 * Config, state (sessions/trust) and cache are separated so that clearing the
 * cache can never destroy credentials, and so a future `--profile` flag has an
 * obvious seam. Honours XDG on Linux and `%APPDATA%`/`%LOCALAPPDATA%` on
 * Windows instead of hardcoding `~/.config`, which the previous implementation
 * did (breaking on Windows, where `~/.config` is not a real location).
 *
 * `ARES_HOME` overrides everything — used by the test suite and by anyone
 * running multiple isolated installs.
 */

const APP = 'ares';

export interface AppPaths {
  /** Credentials + settings. */
  readonly config: string;
  /** Sessions, workspace trust, undo journals. */
  readonly state: string;
  /** Disposable: update checks, transcripts. */
  readonly cache: string;
  /** Log files. */
  readonly logs: string;
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value !== undefined && value.trim() !== '' ? value : undefined;
}

export function resolveAppPaths(): AppPaths {
  const override = env('ARES_HOME');
  if (override) {
    return {
      config: join(override, 'config'),
      state: join(override, 'state'),
      cache: join(override, 'cache'),
      logs: join(override, 'logs'),
    };
  }

  const home = homedir();

  if (process.platform === 'win32') {
    const appData = env('APPDATA') ?? join(home, 'AppData', 'Roaming');
    const localAppData = env('LOCALAPPDATA') ?? join(home, 'AppData', 'Local');
    return {
      config: join(appData, APP, 'config'),
      state: join(appData, APP, 'state'),
      cache: join(localAppData, APP, 'cache'),
      logs: join(localAppData, APP, 'logs'),
    };
  }

  if (process.platform === 'darwin') {
    const support = join(home, 'Library', 'Application Support', APP);
    return {
      config: support,
      state: join(support, 'state'),
      cache: join(home, 'Library', 'Caches', APP),
      logs: join(home, 'Library', 'Logs', APP),
    };
  }

  const xdgConfig = env('XDG_CONFIG_HOME') ?? join(home, '.config');
  const xdgState = env('XDG_STATE_HOME') ?? join(home, '.local', 'state');
  const xdgCache = env('XDG_CACHE_HOME') ?? join(home, '.cache');
  return {
    config: join(xdgConfig, APP),
    state: join(xdgState, APP),
    cache: join(xdgCache, APP),
    logs: join(xdgState, APP, 'logs'),
  };
}

/** Per-project directory ARES writes into (specs, reports). Kept out of git by convention. */
export const PROJECT_DIR_NAME = '.ares';
