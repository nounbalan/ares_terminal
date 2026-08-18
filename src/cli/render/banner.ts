/**
 * The ARES startup banner.
 *
 * The artwork is from the rebuild specification. It is rendered in the brand
 * colour with the tagline beneath.
 *
 * Two practical concerns the previous header ignored:
 *
 *  - **Width.** The art is 62 columns. On a narrower terminal Ink wraps every
 *    line and the result is unreadable, so a compact wordmark is used below a
 *    threshold.
 *  - **Encoding.** A terminal without UTF-8 renders the block characters as
 *    mojibake, so an ASCII fallback is available.
 */

const LOGO: readonly string[] = [
  '::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::',
  ':::::::::::.%@%:::::::.-::::::::::::::::::..:::::::..:::::::::',
  '::::::::::::@@@@::::::%@@@%:::::::::::::*@@@:::::@@@#:::::::::',
  ':::::::::::@@@@@%::::.@@@@@@@%::::::::%@@@-::.:@@@@=.:::::::::',
  ':::::::::.#@@:+@@::::.@@@.:-@@@@::::@@@@+.::-@@@%+.:::::::::::',
  ':::::::::@@@:..@@@:::.@@@:::@@@@::%@@@-=@@:::%@@@#.:::::::::::',
  '::::::::@@@*..:-@%#:::@@@.%@@@::.-@@@@.:@@%..::@@@@%::::::::::',
  ':::::::%@@*:...:@@@=:.@@@:+@@@#::::+@@@@::::::..+@@@:..:::::::',
  '::::::-@@@+::..::@@@:.@@%.:.:@@@@::::%@@@@:::.:@+@%:.:::::::::',
  '::::::::@@@@:.:@@@@+::*@*.::::=@@@@-:::=@@@+::@@*::.::::::::::',
  ':::::::::::::::::::::::::::::::::@@%#::::.::::.:::::::::::::::',
  ':::::::::::::::::::::::::::::::::::+#@:..:::::::::::::::::::::',
  '::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::',
  ':::::::: Autonomous Reasoning & Execution System :::::::::::::',
  '::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::',
];

/** Shown when the terminal is too narrow for the full artwork. */
const COMPACT: readonly string[] = [
  '  /\\  ___ ___ ___ ',
  ' /--\\ |   |_  |__ ',
  '/    \\|__ |__  __|',
  '  Autonomous Reasoning & Execution System',
];

const LOGO_WIDTH = 62;

export interface BannerOptions {
  readonly width: number;
  readonly version: string;
  /** Set false for terminals that cannot render the block characters. */
  readonly unicode?: boolean;
}

export function bannerLines(options: BannerOptions): readonly string[] {
  const unicode = options.unicode ?? supportsUnicode();
  if (options.width < LOGO_WIDTH || !unicode) return COMPACT;
  return LOGO;
}

/**
 * Best-effort UTF-8 detection.
 *
 * Checks the locale environment variables, which is the only signal available
 * without probing the terminal. Windows Terminal and modern macOS/Linux
 * terminals are UTF-8 by default, so absence of a locale is treated as capable.
 */
export function supportsUnicode(): boolean {
  if (process.env['ARES_ASCII'] !== undefined) return false;
  const locale = process.env['LC_ALL'] ?? process.env['LC_CTYPE'] ?? process.env['LANG'];
  if (locale === undefined) return process.platform !== 'win32' || process.env['WT_SESSION'] !== undefined;
  return /UTF-?8/i.test(locale);
}
