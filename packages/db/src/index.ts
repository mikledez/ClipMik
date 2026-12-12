import { AppError } from '@clipmik/core';
import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from './generated/prisma/client.ts';

export interface CreatePrismaClientOptions {
  /** Explicit connection string. Falls back to `process.env.DATABASE_URL`. */
  databaseUrl?: string;
  /** Emit SQL query logs. */
  logQueries?: boolean;
}

/**
 * Create a Prisma client backed by the PostgreSQL driver adapter.
 *
 * This is the server-only entry point. Client/browser code must import
 * `@clipmik/db/browser` instead, never this entry.
 *
 * No global singleton is registered here: the web and worker processes own the
 * lifecycle of their own client so they can disconnect cleanly on shutdown.
 */
export function createPrismaClient(
  options: CreatePrismaClientOptions = {},
): PrismaClient {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new AppError(
      'CONFIG_ERROR',
      'DATABASE_URL is required to create a Prisma client',
      500,
    );
  }

  const adapter = new PrismaPg({ connectionString: databaseUrl });

  return new PrismaClient({
    adapter,
    log: options.logQueries ? ['query'] : [],
  });
}

export * from './generated/prisma/client.ts';
