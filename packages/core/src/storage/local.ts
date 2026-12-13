import { constants as fsConstants } from 'node:fs';
import * as fsp from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { StorageError, ValidationError } from '../errors';
import type { Logger } from '../logger';
import { assertStorageKey, sanitizeFilename } from './keys';
import type { Storage } from './types';

export interface LocalStorageOptions {
  baseDir: string;
  logger?: Logger;
}

const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** Errors where a hard link is impossible but a copy still works. */
function isLinkFallbackCode(code: string | undefined): boolean {
  return (
    code === 'EXDEV' ||
    code === 'EPERM' ||
    code === 'ENOTSUP' ||
    code === 'EMLINK' ||
    code === 'EACCES'
  );
}

/**
 * Local-disk storage. All object keys are relative to `baseDir`; staging files
 * live under `<baseDir>/.staging` and are never addressable through the public
 * key namespace.
 *
 * Symlink limitation: keys reject traversal and the final path component is
 * checked with lstat / opened with O_NOFOLLOW. Parent directory components are
 * not realpath-hardened; a process that can replace an intermediate directory
 * inside `baseDir` is outside the M1 threat model.
 */
export class LocalStorage implements Storage {
  readonly baseDir: string;
  readonly stagingDir: string;
  private readonly logger?: Logger;
  private readyPromise: Promise<void> | undefined;

  constructor(options: LocalStorageOptions) {
    if (typeof options.baseDir !== 'string' || options.baseDir.trim().length === 0) {
      throw new ValidationError('baseDir must be a non-empty path');
    }
    this.baseDir = resolve(options.baseDir);
    this.stagingDir = join(this.baseDir, '.staging');
    this.logger = options.logger;
  }

  ensureReady(): Promise<void> {
    if (this.readyPromise === undefined) {
      this.readyPromise = this.prepare().catch((error: unknown) => {
        this.readyPromise = undefined;
        throw error;
      });
    }
    return this.readyPromise;
  }

  private async prepare(): Promise<void> {
    await fsp.mkdir(this.baseDir, { recursive: true, mode: DIRECTORY_MODE });
    await fsp.mkdir(this.stagingDir, { recursive: true, mode: DIRECTORY_MODE });
  }

  /** Logging must never turn a successful publish into a rejection. */
  private safeLog(
    level: 'debug' | 'warn' | 'error',
    message: string,
    context?: Record<string, unknown>,
  ): void {
    try {
      this.logger?.[level](message, context);
    } catch {
      // Intentionally ignored: logging is best-effort.
    }
  }

  private resolveKey(key: string): string {
    assertStorageKey(key);
    const fullPath = resolve(this.baseDir, key);
    const rel = relative(this.baseDir, fullPath);
    if (rel.length === 0 || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new StorageError(`Storage key escapes the storage root: "${key}"`);
    }
    return fullPath;
  }

  /**
   * Only accept absolute staging paths contained by `stagingDir`. This check
   * runs before any filesystem write or unlink, so a caller cannot trick
   * `commitFile` into touching an arbitrary path.
   */
  private resolveStagingPath(stagingPath: string): string {
    if (
      typeof stagingPath !== 'string' ||
      stagingPath.trim().length === 0 ||
      !isAbsolute(stagingPath)
    ) {
      throw new ValidationError('stagingPath must be an absolute path inside the staging directory');
    }

    const resolvedStaging = resolve(stagingPath);
    const rel = relative(this.stagingDir, resolvedStaging);
    if (rel.length === 0 || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new ValidationError(`stagingPath must be inside "${this.stagingDir}"`);
    }
    return resolvedStaging;
  }

  /** Flush staged bytes and return the size observed before publishing. */
  private async syncFile(filePath: string): Promise<number> {
    const handle = await fsp.open(filePath, 'r+');
    try {
      await handle.sync();
      const info = await handle.stat();
      return info.size;
    } finally {
      await handle.close();
    }
  }

  /**
   * Best-effort directory fsync. Some platforms reject fsync on directories;
   * that must never fail an otherwise successful publish.
   */
  private async syncDirectoryBestEffort(directory: string): Promise<void> {
    let handle: FileHandle | undefined;
    try {
      handle = await fsp.open(directory, 'r');
      await handle.sync();
    } catch (error) {
      const code = errorCode(error);
      if (code === 'EINVAL' || code === 'EPERM' || code === 'ENOTSUP' || code === 'EISDIR') {
        this.safeLog('debug', 'directory fsync unsupported', { directory, code });
      } else {
        this.safeLog('warn', 'directory fsync failed', { directory, error: String(error) });
      }
    } finally {
      if (handle !== undefined) {
        await handle.close().catch(() => undefined);
      }
    }
  }

  async createStagingPath(prefix: string): Promise<string> {
    await this.ensureReady();
    const safePrefix = sanitizeFilename(prefix, 'upload');
    const stagingPath = join(this.stagingDir, `${safePrefix}-${randomUUID()}.part`);
    await fsp.writeFile(stagingPath, new Uint8Array(0), { flag: 'wx', mode: FILE_MODE });
    return stagingPath;
  }

  async commitFile(stagingPath: string, key: string): Promise<{ sizeBytes: number }> {
    await this.ensureReady();
    const resolvedStaging = this.resolveStagingPath(stagingPath);

    // Reject a symlinked staging file before fsync/rename can follow it.
    let stagingInfo;
    try {
      stagingInfo = await fsp.lstat(resolvedStaging);
    } catch (error) {
      throw new StorageError(`Failed to inspect staging file "${resolvedStaging}"`, {
        cause: error,
      });
    }
    if (stagingInfo.isSymbolicLink()) {
      throw new StorageError('Refusing to follow symlink for staging path');
    }
    if (!stagingInfo.isFile()) {
      throw new StorageError('Staging path is not a regular file');
    }

    let destination: string | undefined;
    let sizeBytes: number | undefined;
    try {
      destination = this.resolveKey(key);
      await fsp.mkdir(dirname(destination), { recursive: true, mode: DIRECTORY_MODE });

      // Flush staged bytes before publishing so a successful rename cannot
      // expose a file whose contents are still only in the page cache. The
      // size is captured here, before the key becomes visible.
      sizeBytes = await this.syncFile(resolvedStaging);

      try {
        await fsp.rename(resolvedStaging, destination);
      } catch (error) {
        if (errorCode(error) === 'EXDEV') {
          sizeBytes = await this.copyAcrossDevices(resolvedStaging, destination, key);
        } else {
          throw error;
        }
      }
    } catch (error) {
      // Pre-publish failure: the final key was never created, so remove the
      // staging file. Preserve already-typed validation/storage failures.
      await fsp.unlink(resolvedStaging).catch(() => undefined);
      if (error instanceof ValidationError || error instanceof StorageError) {
        throw error;
      }
      this.safeLog('error', 'storage commit failed', { key, error: String(error) });
      throw new StorageError(`Failed to commit object "${key}"`, { cause: error });
    }

    if (destination === undefined || sizeBytes === undefined) {
      // Unreachable: the try block either assigns both or throws.
      throw new StorageError(`Failed to publish object "${key}"`);
    }

    await this.syncDirectoryBestEffort(dirname(destination));
    return { sizeBytes };
  }

  /**
   * Cross-device rename fallback: copy into a hidden temp file in the
   * destination directory, fsync it, then rename into place. On failure the
   * temp file and staging file are removed, so no partial final key exists.
   * Returns the size observed on the temp file before the final rename.
   */
  private async copyAcrossDevices(
    stagingPath: string,
    destination: string,
    key: string,
  ): Promise<number> {
    const tempPath = join(dirname(destination), `.tmp-${randomUUID()}`);
    try {
      await fsp.copyFile(stagingPath, tempPath);
      await fsp.chmod(tempPath, FILE_MODE).catch(() => undefined);

      const handle = await fsp.open(tempPath, 'r+');
      let copiedSize: number;
      try {
        await handle.sync();
        copiedSize = (await handle.stat()).size;
      } finally {
        await handle.close();
      }

      await fsp.rename(tempPath, destination);
      await fsp.unlink(stagingPath).catch(() => undefined);
      this.safeLog('warn', 'storage cross-device commit used copy fallback', { key });
      return copiedSize;
    } catch (error) {
      await fsp.unlink(tempPath).catch(() => undefined);
      await fsp.unlink(stagingPath).catch(() => undefined);
      this.safeLog('error', 'storage cross-device commit failed', { key, error: String(error) });
      throw new StorageError(`Failed to commit object "${key}"`, { cause: error });
    }
  }

  async get(key: string): Promise<{ stream: Readable; sizeBytes: number }> {
    const fullPath = this.resolveKey(key);

    let info;
    try {
      info = await fsp.lstat(fullPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new StorageError(`Object not found: "${key}"`, { cause: error });
      }
      throw new StorageError(`Failed to stat object "${key}"`, { cause: error });
    }
    if (info.isSymbolicLink()) {
      throw new StorageError(`Refusing to follow symlink: "${key}"`);
    }
    if (!info.isFile()) {
      throw new StorageError(`Object is not a file: "${key}"`);
    }

    let handle: FileHandle;
    try {
      handle = await fsp.open(fullPath, fsConstants.O_NOFOLLOW | fsConstants.O_RDONLY);
    } catch (error) {
      throw new StorageError(`Failed to open object "${key}"`, { cause: error });
    }

    try {
      return { stream: handle.createReadStream(), sizeBytes: info.size };
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw new StorageError(`Failed to read object "${key}"`, { cause: error });
    }
  }

  async stat(key: string): Promise<{ sizeBytes: number } | null> {
    const fullPath = this.resolveKey(key);
    try {
      const info = await fsp.lstat(fullPath);
      if (info.isSymbolicLink()) {
        throw new StorageError(`Refusing to follow symlink: "${key}"`);
      }
      if (!info.isFile()) {
        return null;
      }
      return { sizeBytes: info.size };
    } catch (error) {
      if (error instanceof StorageError) {
        throw error;
      }
      if (errorCode(error) === 'ENOENT') {
        return null;
      }
      throw new StorageError(`Failed to stat object "${key}"`, { cause: error });
    }
  }

  async localPath(key: string): Promise<string> {
    const fullPath = this.resolveKey(key);

    let info;
    try {
      info = await fsp.lstat(fullPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new StorageError(`Object not found: "${key}"`, { cause: error });
      }
      throw new StorageError(`Failed to stat object "${key}"`, { cause: error });
    }
    if (info.isSymbolicLink()) {
      throw new StorageError(`Refusing to follow symlink: "${key}"`);
    }
    if (!info.isFile()) {
      throw new StorageError(`Object is not a regular file: "${key}"`);
    }

    return fullPath;
  }

  async importFile(sourcePath: string, key: string): Promise<{ sizeBytes: number }> {
    if (
      typeof sourcePath !== 'string' ||
      sourcePath.trim().length === 0 ||
      !isAbsolute(sourcePath)
    ) {
      throw new ValidationError('sourcePath must be an absolute path');
    }

    let sourceInfo;
    try {
      sourceInfo = await fsp.lstat(sourcePath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new StorageError(`Import source not found: "${sourcePath}"`, { cause: error });
      }
      throw new StorageError(`Failed to inspect import source "${sourcePath}"`, { cause: error });
    }
    if (sourceInfo.isSymbolicLink()) {
      throw new StorageError('Refusing to import a symlinked file');
    }
    if (!sourceInfo.isFile()) {
      throw new StorageError('Import source is not a regular file');
    }

    await this.ensureReady();
    const staging = await this.createStagingPath('import');
    // Replace the placeholder with a hardlink or copy of the source.
    await fsp.unlink(staging).catch(() => undefined);

    try {
      // A hard link shares the source inode, so commitFile's read/write fsync
      // would need write access to the user's original. Only link writable
      // sources; otherwise use copyFile (which may clone on APFS/btrfs).
      let useCopy = !(await this.canWrite(sourcePath));
      if (!useCopy) {
        try {
          await fsp.link(sourcePath, staging);
        } catch (error) {
          if (!isLinkFallbackCode(errorCode(error))) {
            throw error;
          }
          useCopy = true;
        }
      }
      if (useCopy) {
        await fsp.copyFile(sourcePath, staging, fsConstants.COPYFILE_FICLONE);
      }
      return await this.commitFile(staging, key);
    } catch (error) {
      await fsp.unlink(staging).catch(() => undefined);
      if (error instanceof ValidationError || error instanceof StorageError) {
        throw error;
      }
      throw new StorageError(`Failed to import file at "${key}"`, { cause: error });
    }
  }

  /** True when the file can be opened read/write, required by commitFile's fsync. */
  private async canWrite(path: string): Promise<boolean> {
    try {
      await fsp.access(path, fsConstants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    const fullPath = this.resolveKey(key);

    let info;
    try {
      info = await fsp.lstat(fullPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        return;
      }
      throw new StorageError(`Failed to stat object "${key}"`, { cause: error });
    }
    if (info.isSymbolicLink()) {
      throw new StorageError(`Refusing to follow symlink: "${key}"`);
    }

    try {
      await fsp.unlink(fullPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        return;
      }
      throw new StorageError(`Failed to delete object "${key}"`, { cause: error });
    }
  }
}
