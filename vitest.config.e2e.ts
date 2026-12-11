import { defineConfig } from 'vitest/config';
import { testDatabaseUrl } from './test/database.js';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // The suite signs in many times a minute from one IP: rate limits off,
    // except in throttling.e2e-spec.ts, which turns them back on.
    // DATABASE_URL: their own database, never the development one (see
    // test/database.ts). ConfigModule gives process.env priority over .env.
    env: { RATE_LIMIT_ENABLED: 'false', DATABASE_URL: testDatabaseUrl() },
    globalSetup: ['./test/global-setup.ts'],
  },
});
