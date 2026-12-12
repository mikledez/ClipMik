import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config as loadDotenv } from 'dotenv';

/** Data directories that must be anchored at the repository root. */
export const DATA_PATH_ENV_KEYS = ['LOCAL_STORAGE_DIR', 'TEMP_DIR'] as const;

/** Repository root derived from this module, so cwd does not matter. */
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Return a copy of `env` where relative `LOCAL_STORAGE_DIR` / `TEMP_DIR`
 * values are resolved against `baseDir`. Absolute and missing values are left
 * untouched. Pure so it can be unit tested without touching `process.env`.
 */
export function normalizeDataPaths(
  env: NodeJS.ProcessEnv,
  baseDir: string,
): NodeJS.ProcessEnv {
  const normalized: NodeJS.ProcessEnv = { ...env };

  for (const key of DATA_PATH_ENV_KEYS) {
    const value = normalized[key];
    if (typeof value === 'string' && value.trim().length > 0 && !isAbsolute(value)) {
      normalized[key] = resolve(baseDir, value);
    }
  }

  return normalized;
}

/**
 * Load the repository-root `.env` once at bootstrap.
 *
 * The path is resolved from this module (not `process.cwd()`) so the worker
 * behaves the same when started from the repo root or through a workspace
 * filter. Real environment variables always win: `override` stays false.
 *
 * Relative storage paths are then anchored at the repository root because
 * `pnpm --filter` runs the worker with `apps/worker` as its cwd.
 */
export function loadEnv(): void {
  loadDotenv({
    path: fileURLToPath(new URL('../../../.env', import.meta.url)),
    quiet: true,
    override: false,
  });

  const normalized = normalizeDataPaths(process.env, REPO_ROOT);
  for (const key of DATA_PATH_ENV_KEYS) {
    const value = normalized[key];
    if (value !== undefined) {
      process.env[key] = value;
    }
  }
}
