import { defineConfig } from 'tsup';

/**
 * Single bundled ESM entry point.
 *
 * Everything (including the version string, injected below) is baked into
 * `dist/index.js`, so the shipped artifact has no runtime module resolution and
 * no dependency on `package.json` being present at a particular relative path —
 * a fragility in the previous build, which did
 * `readFileSync(new URL('../package.json', import.meta.url))` and broke
 * depending on how the binary was linked.
 */
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  treeshake: true,
  minify: false,
  banner: { js: '#!/usr/bin/env node' },
  define: {
    __ARES_VERSION__: JSON.stringify(process.env.npm_package_version ?? '1.0.0'),
  },
});
