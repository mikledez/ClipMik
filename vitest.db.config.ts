import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['**/*.db.test.ts'],
    exclude: ['**/node_modules/**'],
    fileParallelism: false,
    sequence: {
      concurrent: false,
    },
  },
});
