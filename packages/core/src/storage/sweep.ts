import * as fsp from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { StorageError, ValidationError } from '../errors';

export interface SweepResult {
  /** Absolute paths of files that were removed. */
  removed: string[];
  /** Number of files that were still present and intentionally kept. */
  kept: number;
}

export interface SweepOptions {
  /**
   * Absolute or base-directory-relative paths of in-flight uploads. They are
   * skipped even if their mtime is already past the TTL.
   */
  activePaths?: ReadonlySet<string>;
  /** Optional warning sink for skipped symlinked staging directories. */
  onWarn?: (message: string) => void;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function safeWarn(onWarn: ((message: string) => void) | undefined, message: string): void {
  try {
    onWarn?.(message);
  } catch {
    // A warning callback must never break the sweep.
  }
}

/**
 * Remove stale files from `<baseDir>/.staging`.
 *
 * M1 scope: only the staging directory is swept (non-recursively), and the
 * `.staging` directory itself is never removed. Stale `.tmp-*` files in
 * storage destinations are intentionally left to a later milestone; the
 * cross-device commit path already cleans its own temp file on failure.
 *
 * The web process runs this once at startup, before accepting requests. Any
 * periodic sweep must pass the set of active upload paths so an upload that is
 * being written is not deleted.
 */
export async function sweepStaging(
  baseDir: string,
  ttlMs: number,
  now: number = Date.now(),
  options: SweepOptions = {},
): Promise<SweepResult> {
  if (typeof baseDir !== 'string' || baseDir.trim().length === 0) {
    throw new ValidationError('baseDir must be a non-empty path');
  }
  if (!Number.isFinite(ttlMs) || ttlMs < 0) {
    throw new ValidationError('ttlMs must be a non-negative finite number');
  }
  if (!Number.isFinite(now)) {
    throw new ValidationError('now must be a finite number');
  }

  const resolvedBaseDir = resolve(baseDir);
  const stagingDir = join(resolvedBaseDir, '.staging');

  let stagingInfo;
  try {
    stagingInfo = await fsp.lstat(stagingDir);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { removed: [], kept: 0 };
    }
    throw new StorageError(`Failed to inspect staging directory "${stagingDir}"`, {
      cause: error,
    });
  }

  // lstat (not stat) so a symlinked .staging is never followed.
  if (!stagingInfo.isDirectory()) {
    safeWarn(
      options.onWarn,
      `Skipping staging sweep because "${stagingDir}" is not a real directory`,
    );
    return { removed: [], kept: 0 };
  }

  let entries;
  try {
    entries = await fsp.readdir(stagingDir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { removed: [], kept: 0 };
    }
    throw new StorageError(`Failed to read staging directory "${stagingDir}"`, { cause: error });
  }

  const activePaths = new Set<string>();
  for (const activePath of options.activePaths ?? []) {
    activePaths.add(resolve(resolvedBaseDir, activePath));
  }

  const removed: string[] = [];
  let kept = 0;

  for (const entry of entries) {
    // Only regular files: symlinks and directories are never followed.
    if (!entry.isFile()) {
      continue;
    }

    const fullPath = join(stagingDir, entry.name);
    if (activePaths.has(resolve(fullPath))) {
      kept += 1;
      continue;
    }

    let candidate;
    try {
      candidate = await fsp.stat(fullPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        continue;
      }
      throw new StorageError(`Failed to stat staging file "${fullPath}"`, { cause: error });
    }

    // TTL boundary is inclusive: an age equal to the TTL is removed.
    if (now - candidate.mtimeMs < ttlMs) {
      kept += 1;
      continue;
    }

    // Re-stat immediately before unlinking. If mtime changed, the file is
    // being written and must be left for the next sweep.
    let latest;
    try {
      latest = await fsp.stat(fullPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        continue;
      }
      throw new StorageError(`Failed to stat staging file "${fullPath}"`, { cause: error });
    }
    if (latest.mtimeMs !== candidate.mtimeMs) {
      kept += 1;
      continue;
    }

    try {
      await fsp.unlink(fullPath);
      removed.push(fullPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        continue;
      }
      throw new StorageError(`Failed to remove staging file "${fullPath}"`, { cause: error });
    }
  }

  return { removed, kept };
}
