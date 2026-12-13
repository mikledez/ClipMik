import type { Readable } from 'node:stream';

/**
 * Narrow storage abstraction for the M1 local-disk implementation.
 *
 * `commitFile` separates two guarantees:
 * - Atomic visibility: once it resolves, readers see the complete object under
 *   the final key, never a partial write. Implementations publish with a
 *   same-directory rename.
 * - Durability: implementations should fsync staged data before publishing and
 *   best-effort fsync the destination directory afterwards. Directory fsync is
 *   not supported on every platform, so a failure there must not surface as a
 *   commit failure.
 */
export interface Storage {
  ensureReady(): Promise<void>;

  /**
   * Reserve a writable staging path (outside the namespace returned by
   * `get`) and return it. Callers write the upload there, then `commitFile`.
   */
  createStagingPath(prefix: string): Promise<string>;

  /**
   * Atomically publish `stagingPath` at `key`. On success the staging path is
   * gone. Returns the final object size in bytes.
   */
  commitFile(stagingPath: string, key: string): Promise<{ sizeBytes: number }>;

  get(key: string): Promise<{ stream: Readable; sizeBytes: number }>;

  stat(key: string): Promise<{ sizeBytes: number } | null>;

  delete(key: string): Promise<void>;

  /**
   * Optional capability: return the absolute path of an existing stored regular
   * file so it can be read in place without copying. The path is for read-only
   * use; callers must not mutate or delete the stored file.
   *
   * Rejects with `StorageError` when the object is missing, a symlink, or not a
   * regular file (the same checks `get` applies).
   */
  localPath?(key: string): Promise<string>;

  /**
   * Optional capability: publish an existing local file at `key`, avoiding a
   * full copy when the platform allows it. Implementations may hard-link the
   * source, clone it (copy-on-write), or copy it.
   *
   * Returns the stored object size in bytes.
   */
  importFile?(sourcePath: string, key: string): Promise<{ sizeBytes: number }>;
}
