import { fileURLToPath } from 'node:url';

import { config as loadEnv } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env files automatically. Load the repository-root
// .env explicitly so the CLI sees the same DATABASE_URL as the app.
loadEnv({
  path: fileURLToPath(new URL('../../.env', import.meta.url)),
  quiet: true,
});

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // No fallback: generate/validate work without a URL, but migrate commands
    // fail clearly instead of silently targeting an unintended local database.
    url: process.env.DATABASE_URL ?? '',
    // Prisma 7 exposes the shadow database through config instead of the old
    // `--shadow-database-url` CLI flag. Only the drift script sets this.
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
});
