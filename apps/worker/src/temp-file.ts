import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import type { Storage } from '@clipmik/core';

/** Temp downloads are named `<prefix>-<uuid>.media`; the startup sweep relies on it. */
export type TempFilePrefix = 'probe' | 'render';

/**
 * Copy a stored object to a private temp file and return its path.
 *
 * The directory is created 0700 and the file 0600: source videos are user
 * media. The copy observes `signal` so shutdown cancels a large download. On
 * any failure the partial file is removed before the error is rethrown, so
 * callers only own the path once this resolves.
 */
export async function downloadToTemp(
  storage: Storage,
  key: string,
  dir: string,
  prefix: TempFilePrefix,
  signal?: AbortSignal,
): Promise<string> {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = join(dir, `${prefix}-${randomUUID()}.media`);

  try {
    const object = await storage.get(key);
    await pipeline(
      object.stream,
      createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
    return tempPath;
  } catch (error) {
    await removeQuietly(tempPath);
    throw error;
  }
}

/** A readable source path plus a release hook that cleans up any temp copy. */
export interface LocalSource {
  path: string;
  release: () => Promise<void>;
}

/**
 * Open a stored object for reading.
 *
 * When the storage driver can expose the stored file directly (`localPath`),
 * it is used in place and `release` is a no-op — the stored file is never
 * copied or deleted. Otherwise the object is downloaded to a private temp file
 * and `release` removes it.
 */
export async function openLocalSource(
  storage: Storage,
  key: string,
  dir: string,
  prefix: TempFilePrefix,
  signal?: AbortSignal,
): Promise<LocalSource> {
  if (storage.localPath !== undefined) {
    const path = await storage.localPath(key);
    return { path, release: async () => undefined };
  }

  const tempPath = await downloadToTemp(storage, key, dir, prefix, signal);
  return { path: tempPath, release: () => removeQuietly(tempPath) };
}

/** Unlink a file, ignoring every error (missing file, permissions, races). */
export async function removeQuietly(path: string): Promise<void> {
  await fsp.unlink(path).catch(() => undefined);
}
