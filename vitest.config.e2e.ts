import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // The suite signs in many times a minute from one IP: rate limits off,
    // except in throttling.e2e-spec.ts, which turns them back on.
    env: { RATE_LIMIT_ENABLED: 'false' },
  },
});
