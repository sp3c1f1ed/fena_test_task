import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    // All test files share one Postgres database, so files run one at a time.
    // Concurrency is tested inside files, with real parallel transactions.
    fileParallelism: false,
    testTimeout: 15_000,
  },
});
