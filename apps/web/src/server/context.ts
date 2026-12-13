import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { createLogger, createReadyStorage, getConfig } from '@clipmik/core';
import { createPrismaClient } from '@clipmik/db';
import { createMediaQueue, enqueueProbe, enqueueRender, pingQueue } from '@clipmik/queue';
import { config as loadDotenv } from 'dotenv';

import type { WebDeps } from './handlers';
import { createWebRepository } from './repository';

/** Walk up from `start` to the directory holding pnpm-workspace.yaml. */
export function findRepoRoot(start: string): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return resolve(start);
    }
    dir = parent;
  }
}

function anchor(value: string, root: string): string {
  return isAbsolute(value) ? value : resolve(root, value);
}

/**
 * Load the repository-root .env (real environment variables win) and anchor
 * relative data paths at the repository root, mirroring the worker, so both
 * processes agree on where storage and imports live.
 */
let envLoaded = false;

export function loadWebEnv(): void {
  if (envLoaded) {
    return;
  }
  envLoaded = true;
  const root = findRepoRoot(process.cwd());
  loadDotenv({ path: join(root, '.env'), quiet: true, override: false });
  for (const key of ['LOCAL_STORAGE_DIR', 'TEMP_DIR'] as const) {
    const value = process.env[key];
    if (value !== undefined && value.trim().length > 0) {
      process.env[key] = anchor(value, root);
    }
  }
  const importDirs = process.env.IMPORT_DIRS ?? './.data/imports';
  process.env.IMPORT_DIRS = importDirs
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => anchor(part, root))
    .join(',');
}

async function createDeps(): Promise<WebDeps> {
  loadWebEnv();
  const config = getConfig();
  const logger = createLogger({ level: config.logLevel });
  const storage = await createReadyStorage(config, logger);
  for (const dir of config.importDirs) {
    await mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => undefined);
  }
  const prisma = createPrismaClient({ databaseUrl: config.databaseUrl });
  const queue = createMediaQueue(config, logger);
  queue.on('error', (error) => {
    logger.error('queue error', { error: error.message });
  });

  return {
    repository: createWebRepository(prisma),
    storage,
    config,
    logger,
    newId: () => randomUUID(),
    queue: {
      async enqueueProbe(sourceId) {
        await bounded(enqueueProbe(queue, sourceId, config), 'enqueue probe');
      },
      async enqueueRender(clipId) {
        await bounded(enqueueRender(queue, clipId, config), 'enqueue render');
      },
      async ping() {
        await bounded(pingQueue(queue), 'redis ping');
      },
    },
  };
}

/**
 * BullMQ clients retry forever while Redis is down, so a bare `queue.add`
 * would hang the request. Bound every producer call; a late success after a
 * timeout is harmless because the worker skips terminal rows.
 */
const QUEUE_CALL_TIMEOUT_MS = 5_000;

function bounded<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), QUEUE_CALL_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const globalForDeps = globalThis as unknown as { clipmikDeps?: Promise<WebDeps> };

/** Process-wide dependencies, created once (and reused across dev reloads). */
export function getDeps(): Promise<WebDeps> {
  if (globalForDeps.clipmikDeps === undefined) {
    globalForDeps.clipmikDeps = createDeps().catch((error: unknown) => {
      globalForDeps.clipmikDeps = undefined;
      throw error;
    });
  }
  return globalForDeps.clipmikDeps;
}
