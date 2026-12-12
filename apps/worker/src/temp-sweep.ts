import * as fsp from 'node:fs/promises';
import { join } from 'node:path';

const PROBE_FILE_PATTERN = /^probe-.*\.media$/;

export interface TempSweepResult {
  /** Probe files removed because they were older than the TTL. */
  removed: number;
  /** Probe files younger than the TTL. */
  kept: number;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * Remove stale `probe-*.media` downloads from the worker temp directory.
 *
 * Non-recursive and intentionally narrow: only files the probe processor
 * creates are considered. A missing directory is a no-op, and unlink failures
 * never abort the sweep (the next startup tries again).
 */
export async function sweepTempDir(
  dir: string,
  ttlMs: number,
  now: number = Date.now(),
): Promise<TempSweepResult> {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { removed: 0, kept: 0 };
    }
    throw error;
  }

  let removed = 0;
  let kept = 0;

  for (const entry of entries) {
    if (!entry.isFile() || !PROBE_FILE_PATTERN.test(entry.name)) {
      continue;
    }

    const fullPath = join(dir, entry.name);

    let info;
    try {
      info = await fsp.stat(fullPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        continue;
      }
      kept += 1;
      continue;
    }

    if (now - info.mtimeMs < ttlMs) {
      kept += 1;
      continue;
    }

    try {
      await fsp.unlink(fullPath);
      removed += 1;
    } catch {
      // A file that cannot be unlinked is left for the next sweep.
      kept += 1;
    }
  }

  return { removed, kept };
}
