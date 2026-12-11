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
}
