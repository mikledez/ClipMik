import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['**/*.db.test.ts'],
    exclude: ['**/node_modules/**'],
    setupFiles: ['./vitest.db.setup.ts'],
    fileParallelism: false,
    sequence: {
      concurrent: false,
    },
  },
});
