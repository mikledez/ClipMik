import { z } from 'zod';
import { ValidationError } from './errors';

/**
 * Environment configuration.
 *
 * Parsing is lazy: importing this module never throws, even with an invalid
 * environment. The first `getConfig()` call validates and caches the result.
 * This module intentionally does not read `.env` files; the process environment
 * is the single source of truth.
 */

export const LOCAL_ONLY_STORAGE_MESSAGE = (driver: string): string =>
  `Storage driver "${driver}" is not implemented in M1; only local storage is supported`;

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const nonNegativeInt = (fallback: number) =>
  z.coerce.number().int().nonnegative().default(fallback);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: positiveInt(3000),

  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://clipmik:clipmik@localhost:5432/clipmik?schema=public'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  STORAGE_DRIVER: z.string().min(1).default('local'),
  LOCAL_STORAGE_DIR: z.string().min(1).default('./.data/storage'),
  TEMP_DIR: z.string().min(1).default('./.data/tmp'),
  IMPORT_DIRS: z.string().min(1).default('./.data/imports'),

  MAX_CLIP_DURATION_SECONDS: positiveInt(3600),
  MIN_CLIP_DURATION_MS: nonNegativeInt(500),
  OUTPUT_DURATION_TOLERANCE_MS: nonNegativeInt(350),

  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  FFPROBE_PATH: z.string().min(1).default('ffprobe'),

  WORKER_CONCURRENCY: positiveInt(1),
  JOB_ATTEMPTS: positiveInt(3),
  JOB_BACKOFF_MS: nonNegativeInt(2000),
  JOB_LOCK_DURATION_MS: positiveInt(600000),

  RECONCILE_INTERVAL_MS: positiveInt(60000),
  RECONCILE_GRACE_MS: nonNegativeInt(30000),
  RECONCILE_BATCH_SIZE: positiveInt(100),
  STAGING_TTL_MS: positiveInt(86_400_000),

  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
});

export type ParsedEnv = z.infer<typeof envSchema>;

export interface AppConfig {
  nodeEnv: ParsedEnv['NODE_ENV'];
  port: number;

  databaseUrl: string;
  redisUrl: string;

  storageDriver: 'local';
  localStorageDir: string;
  tempDir: string;
  /** Comma-separated `IMPORT_DIRS`, trimmed and with empty entries removed. */
  importDirs: string[];

  maxClipDurationSeconds: number;
  /** Derived from `maxClipDurationSeconds`. */
  maxClipDurationMs: number;
  minClipDurationMs: number;
  outputDurationToleranceMs: number;

  ffmpegPath: string;
  ffprobePath: string;

  workerConcurrency: number;
  jobAttempts: number;
  jobBackoffMs: number;
  jobLockDurationMs: number;

  reconcileIntervalMs: number;
  reconcileGraceMs: number;
  reconcileBatchSize: number;
  stagingTtlMs: number;

  logLevel: LogLevel;
}

export function parseConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new ValidationError(`Invalid environment configuration: ${details}`, {
      cause: result.error,
    });
  }

  const parsed = result.data;

  if (parsed.STORAGE_DRIVER !== 'local') {
    throw new ValidationError(LOCAL_ONLY_STORAGE_MESSAGE(parsed.STORAGE_DRIVER));
  }

  const importDirs = parsed.IMPORT_DIRS.split(',')
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0);
  if (importDirs.length === 0) {
    throw new ValidationError('IMPORT_DIRS must contain at least one directory');
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    storageDriver: 'local',
    localStorageDir: parsed.LOCAL_STORAGE_DIR,
    tempDir: parsed.TEMP_DIR,
    importDirs,
    maxClipDurationSeconds: parsed.MAX_CLIP_DURATION_SECONDS,
    maxClipDurationMs: parsed.MAX_CLIP_DURATION_SECONDS * 1000,
    minClipDurationMs: parsed.MIN_CLIP_DURATION_MS,
    outputDurationToleranceMs: parsed.OUTPUT_DURATION_TOLERANCE_MS,
    ffmpegPath: parsed.FFMPEG_PATH,
    ffprobePath: parsed.FFPROBE_PATH,
    workerConcurrency: parsed.WORKER_CONCURRENCY,
    jobAttempts: parsed.JOB_ATTEMPTS,
    jobBackoffMs: parsed.JOB_BACKOFF_MS,
    jobLockDurationMs: parsed.JOB_LOCK_DURATION_MS,
    reconcileIntervalMs: parsed.RECONCILE_INTERVAL_MS,
    reconcileGraceMs: parsed.RECONCILE_GRACE_MS,
    reconcileBatchSize: parsed.RECONCILE_BATCH_SIZE,
    stagingTtlMs: parsed.STAGING_TTL_MS,
    logLevel: parsed.LOG_LEVEL,
  };
}

let cachedConfig: AppConfig | undefined;

export function getConfig(): AppConfig {
  if (cachedConfig === undefined) {
    cachedConfig = parseConfig(process.env);
  }
  return cachedConfig;
}

/** Test helper: clear the cached configuration. */
export function resetConfigCache(): void {
  cachedConfig = undefined;
}
