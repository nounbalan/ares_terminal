import chalk, { Chalk, type ChalkInstance } from 'chalk';

/**
 * Terminal theme.
 *
 * ARES brand red, per the rebuild specification. Colour support is resolved once
 * here, honouring `NO_COLOR`, `FORCE_COLOR` and TTY detection, rather than each
 * module calling `chalk.*` and hoping — which meant the previous implementation
 * emitted ANSI escapes into piped output and into CI logs.
 */

export const BRAND = '#e63946';
export const BRAND_BRIGHT = '#ff6b6b';
export const BRAND_DIM = '#a02733';

export type ColorMode = 'auto' | 'always' | 'never';

/**
 * Whether to colourise.
 *
 * `NO_COLOR` (any value) wins over everything: it is a user-level accessibility
 * and tooling signal, so a config of `always` should not override it.
 */
export function resolveColorEnabled(mode: ColorMode, stream: { isTTY?: boolean } = process.stdout): boolean {
  if (process.env['NO_COLOR'] !== undefined) return false;
  if (mode === 'never') return false;
  if (mode === 'always') return true;
  if (process.env['FORCE_COLOR'] !== undefined && process.env['FORCE_COLOR'] !== '0') return true;
  return stream.isTTY === true;
}

export interface Palette {
  readonly brand: ChalkInstance;
  readonly brandBright: ChalkInstance;
  readonly success: ChalkInstance;
  readonly error: ChalkInstance;
  readonly warning: ChalkInstance;
  readonly info: ChalkInstance;
  readonly dim: ChalkInstance;
  readonly bold: ChalkInstance;
  readonly code: ChalkInstance;
  readonly heading: ChalkInstance;
  readonly diffAdd: ChalkInstance;
  readonly diffRemove: ChalkInstance;
}

export function createPalette(enabled: boolean): Palette {
  // level 0 makes every chalk call a pass-through, so callers never branch on
  // whether colour is on — they just use the palette.
  const c = new Chalk({ level: enabled ? (chalk.level > 0 ? chalk.level : 3) : 0 });
  return {
    brand: c.hex(BRAND),
    brandBright: c.hex(BRAND_BRIGHT),
    success: c.green,
    error: c.red,
    warning: c.yellow,
    info: c.hex(BRAND),
    dim: c.dim,
    bold: c.bold,
    code: c.hex(BRAND_BRIGHT),
    heading: c.bold.underline,
    diffAdd: c.green,
    diffRemove: c.red,
  };
}

export const SYMBOLS = {
  bullet: '\u25CF', // ●
  check: '\u2714', // ✔
  cross: '\u2718', // ✘
  pending: '\u25CB', // ○
  warning: '\u26A0', // ⚠
  arrow: '\u203A', // ›
  spinner: ['\u25D0', '\u25D3', '\u25D1', '\u25D2'] as const, // ◐◓◑◒
  working: ['\u2736', '\u2738', '\u273A', '\u2737'] as const, // ✶✸✺✷
} as const;

/** Terminal width, clamped to something layout code can rely on. */
export function terminalWidth(): number {
  const columns = process.stdout.columns;
  if (typeof columns !== 'number' || Number.isNaN(columns)) return 80;
  return Math.max(40, Math.min(columns, 200));
}
