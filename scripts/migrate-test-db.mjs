// Apply Prisma migrations to TEST_DATABASE_URL (the `_test` database used by
// `pnpm test:db`). Real environment variables win over the root .env.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { config as loadEnv } from 'dotenv';

loadEnv({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true });

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.replace(/^\//, '').endsWith('_test')) {
  console.error('TEST_DATABASE_URL must be set and name a database ending in "_test".');
  process.exit(1);
}

const result = spawnSync('pnpm', ['--filter', '@clipmik/db', 'migrate:deploy'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url },
});
process.exit(result.status ?? 1);
