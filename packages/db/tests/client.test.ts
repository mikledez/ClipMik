import { AppError } from '@clipmik/core';
import { afterEach, describe, expect, it } from 'vitest';

import { createPrismaClient } from '../src/index.ts';

describe('createPrismaClient', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  afterEach(() => {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  it('throws a CONFIG_ERROR without a database URL and does not connect', () => {
    delete process.env.DATABASE_URL;

    let thrown: unknown;
    try {
      createPrismaClient();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AppError);
    expect(thrown).toMatchObject({
      code: 'CONFIG_ERROR',
      status: 500,
    });
    expect((thrown as Error).message).toMatch(/DATABASE_URL is required/);
  });

  it('accepts an explicit database URL without connecting', () => {
    delete process.env.DATABASE_URL;

    const prisma = createPrismaClient({
      databaseUrl: 'postgresql://clipmik:clipmik@127.0.0.1:1/clipmik_test',
    });

    expect(prisma).toBeDefined();
  });
});
