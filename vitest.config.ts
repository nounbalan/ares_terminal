import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    // Each suite that touches the filesystem creates its own temp dir, so
    // parallel files are safe. Threads keep the suite fast.
    pool: 'threads',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/index.ts', 'src/cli/ui/**'],
    },
  },
  define: {
    __ARES_VERSION__: JSON.stringify('0.0.0-test'),
  },
});
