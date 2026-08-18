/**
 * Build-time constants injected by tsup (`define`) and vitest (`define`).
 *
 * Baking the version in at build time removes the previous runtime
 * `readFileSync(new URL('../package.json', import.meta.url))`, which depended on
 * `package.json` sitting at a specific path relative to the bundle and broke
 * under `npm link` and under any packaging that omitted it.
 */
declare const __ARES_VERSION__: string;
