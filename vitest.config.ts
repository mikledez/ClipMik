import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    exclude: ['**/*.db.test.ts', '**/node_modules/**'],
    coverage: {
      enabled: false,
    },
  },
});
