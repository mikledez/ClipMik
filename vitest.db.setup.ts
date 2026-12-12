import { fileURLToPath } from 'node:url';

import { config as loadEnv } from 'dotenv';

// Prisma 7 and Vitest do not load .env files automatically. Load the
// repository-root .env explicitly so `pnpm test:db` sees TEST_DATABASE_URL.
loadEnv({
  path: fileURLToPath(new URL('./.env', import.meta.url)),
  quiet: true,
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error(
    'TEST_DATABASE_URL is required for `pnpm test:db`. Point it at a dedicated ' +
      'database whose name ends in `_test` (for example ' +
      'postgresql://clipmik:clipmik@localhost:5432/clipmik_test).',
  );
}

let parsed: URL;
try {
  parsed = new URL(testDatabaseUrl);
} catch {
  throw new Error('TEST_DATABASE_URL must be a valid PostgreSQL connection URL');
}

const databaseName = parsed.pathname.replace(/^\//, '');
if (!databaseName.endsWith('_test')) {
  throw new Error(
    `TEST_DATABASE_URL must name a database ending in "_test" (got "${databaseName}").`,
  );
}
