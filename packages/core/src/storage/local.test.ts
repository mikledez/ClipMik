import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { StorageError, ValidationError } from '../errors';
import { LocalStorage } from './local';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    copyFile: vi.fn(actual.copyFile),
    mkdir: vi.fn(actual.mkdir),
    open: vi.fn(actual.open),
    rename: vi.fn(actual.rename),
  };
});

const renameMock = vi.mocked(rename);
const copyFileMock = vi.mocked(copyFile);
const mkdirMock = vi.mocked(mkdir);
const openMock = vi.mocked(open);

async function readAll(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('LocalStorage', () => {
  let baseDir: string;
  let storage: LocalStorage;

  beforeEach(async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-storage-'));
    storage = new LocalStorage({ baseDir });
    await storage.ensureReady();
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it('round-trips a staging file through commit, get, stat, and delete', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'hello world');

    const result = await storage.commitFile(stagingPath, 'sources/vs_1/video.mp4');
    expect(result.sizeBytes).toBe(11);
    await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });

    expect(await storage.stat('sources/vs_1/video.mp4')).toEqual({ sizeBytes: 11 });

    const object = await storage.get('sources/vs_1/video.mp4');
    expect(object.sizeBytes).toBe(11);
    expect(await readAll(object.stream)).toBe('hello world');

    await storage.delete('sources/vs_1/video.mp4');
    expect(await storage.stat('sources/vs_1/video.mp4')).toBeNull();
    // Deleting a missing key is a no-op.
    await storage.delete('sources/vs_1/video.mp4');
  });

  it('keeps the staging path inside .staging', async () => {
    const stagingPath = await storage.createStagingPath('source');
    expect(stagingPath.startsWith(join(baseDir, '.staging'))).toBe(true);
    expect(stagingPath.endsWith('.part')).toBe(true);
  });

  it('rejects traversal keys', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'nope');

    await expect(storage.commitFile(stagingPath, '../escape.mp4')).rejects.toThrow(StorageError);
    await expect(storage.get('../escape.mp4')).rejects.toThrow(StorageError);
    await expect(storage.delete('/etc/passwd')).rejects.toThrow(StorageError);
  });

  it('falls back to copy+fsync+rename on EXDEV', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'cross device');

    renameMock.mockRejectedValueOnce(
      Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' }),
    );

    const key = 'sources/vs_2/exdev.mp4';
    const result = await storage.commitFile(stagingPath, key);
    expect(result.sizeBytes).toBe(12);
    expect(await readFile(join(baseDir, key), 'utf8')).toBe('cross device');
    await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const destinationEntries = await readdir(join(baseDir, 'sources/vs_2'));
    expect(destinationEntries.some((name) => name.startsWith('.tmp-'))).toBe(false);
  });

  it('leaves no final key and cleans staging when commit fails', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'partial');

    renameMock.mockRejectedValueOnce(
      Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
    );

    const key = 'sources/vs_3/failed.mp4';
    await expect(storage.commitFile(stagingPath, key)).rejects.toThrow(StorageError);
    expect(await storage.stat(key)).toBeNull();
    await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cleans staging when the key is invalid', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'partial');

    await expect(storage.commitFile(stagingPath, '../escape.mp4')).rejects.toThrow(StorageError);
    await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cleans staging when destination directory creation fails', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'partial');

    mkdirMock.mockRejectedValueOnce(
      Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
    );

    const key = 'sources/vs_5/mkdir-failed.mp4';
    await expect(storage.commitFile(stagingPath, key)).rejects.toThrow(StorageError);
    expect(await storage.stat(key)).toBeNull();
    await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cleans temp and staging when the EXDEV fallback fails', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'cross device');

    renameMock.mockRejectedValueOnce(
      Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' }),
    );
    copyFileMock.mockRejectedValueOnce(
      Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }),
    );

    const key = 'sources/vs_4/exdev-failed.mp4';
    await expect(storage.commitFile(stagingPath, key)).rejects.toThrow(StorageError);
    expect(await storage.stat(key)).toBeNull();
    await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const destinationEntries = await readdir(join(baseDir, 'sources/vs_4'));
    expect(destinationEntries.some((name) => name.startsWith('.tmp-'))).toBe(false);
  });

  it('does not touch a staging path outside .staging', async () => {
    const outsidePath = join(baseDir, 'outside.part');
    await writeFile(outsidePath, 'do not delete');

    await expect(
      storage.commitFile(outsidePath, 'sources/vs_6/outside.mp4'),
    ).rejects.toThrow(ValidationError);
    expect(await readFile(outsidePath, 'utf8')).toBe('do not delete');
  });

  it('cleans temp and staging when the EXDEV final rename fails', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'cross device');

    renameMock
      .mockRejectedValueOnce(
        Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }),
      );

    const key = 'sources/vs_7/exdev-rename-failed.mp4';
    await expect(storage.commitFile(stagingPath, key)).rejects.toThrow(StorageError);
    expect(await storage.stat(key)).toBeNull();
    await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const destinationEntries = await readdir(join(baseDir, 'sources/vs_7'));
    expect(destinationEntries.some((name) => name.startsWith('.tmp-'))).toBe(false);
  });

  it('cleans staging when opening it for fsync fails', async () => {
    const stagingPath = await storage.createStagingPath('source');
    await writeFile(stagingPath, 'fsync me');

    openMock.mockRejectedValueOnce(
      Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
    );

    const key = 'sources/vs_8/fsync-failed.mp4';
    await expect(storage.commitFile(stagingPath, key)).rejects.toThrow(StorageError);
    expect(await storage.stat(key)).toBeNull();
    await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates directories with 0o700 and files with 0o600', async () => {
    expect((await stat(baseDir)).mode & 0o777).toBe(0o700);
    expect((await stat(storage.stagingDir)).mode & 0o777).toBe(0o700);

    const stagingPath = await storage.createStagingPath('source');
    expect((await stat(stagingPath)).mode & 0o777).toBe(0o600);

    const key = 'sources/vs_9/modes.mp4';
    await writeFile(stagingPath, 'modes');
    await storage.commitFile(stagingPath, key);

    expect((await stat(join(baseDir, 'sources'))).mode & 0o777).toBe(0o700);
    expect((await stat(join(baseDir, key))).mode & 0o777).toBe(0o600);
  });

  it('rejects symlinked objects for get, stat, and delete', async () => {
    const key = 'sources/vs_10/real.mp4';
    const targetKey = 'sources/vs_10/target.mp4';
    const targetPath = join(baseDir, targetKey);
    await mkdir(join(baseDir, 'sources/vs_10'), { recursive: true });
    await writeFile(targetPath, 'target');
    const linkPath = join(baseDir, key);
    await symlink(targetPath, linkPath);

    await expect(storage.get(key)).rejects.toThrow(/symlink/);
    await expect(storage.stat(key)).rejects.toThrow(/symlink/);
    await expect(storage.delete(key)).rejects.toThrow(/symlink/);
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(await readFile(targetPath, 'utf8')).toBe('target');
  });

  it('rejects a symlinked staging path', async () => {
    const targetPath = join(baseDir, 'staging-target.part');
    await writeFile(targetPath, 'target');
    const linkedStagingPath = join(storage.stagingDir, 'linked.part');
    await symlink(targetPath, linkedStagingPath);

    await expect(
      storage.commitFile(linkedStagingPath, 'sources/vs_11/linked.mp4'),
    ).rejects.toThrow(/symlink/);
    expect(await readFile(targetPath, 'utf8')).toBe('target');
    expect((await lstat(linkedStagingPath)).isSymbolicLink()).toBe(true);
  });

  describe('localPath', () => {
    it('returns the absolute path of a stored regular file', async () => {
      const stagingPath = await storage.createStagingPath('source');
      await writeFile(stagingPath, 'in place');
      await storage.commitFile(stagingPath, 'sources/vs_12/in-place.mp4');

      const path = await storage.localPath('sources/vs_12/in-place.mp4');
      expect(path).toBe(join(baseDir, 'sources/vs_12/in-place.mp4'));
      expect(await readFile(path, 'utf8')).toBe('in place');
    });

    it('rejects a missing object', async () => {
      await expect(storage.localPath('sources/vs_12/missing.mp4')).rejects.toThrow(
        /Object not found/,
      );
    });

    it('rejects a symlinked object', async () => {
      const targetPath = join(baseDir, 'local-target.mp4');
      await writeFile(targetPath, 'target');
      await mkdir(join(baseDir, 'sources/vs_13'), { recursive: true });
      await symlink(targetPath, join(baseDir, 'sources/vs_13/link.mp4'));

      await expect(storage.localPath('sources/vs_13/link.mp4')).rejects.toThrow(/symlink/);
    });

    it('rejects traversal keys', async () => {
      await expect(storage.localPath('../escape.mp4')).rejects.toThrow(StorageError);
    });
  });

  describe('importFile', () => {
    it('hard-links a writable source and keeps the original', async () => {
      const sourcePath = join(baseDir, 'import-source.mp4');
      await writeFile(sourcePath, 'imported bytes');
      const sourceInfo = await stat(sourcePath);
      const key = 'sources/vs_14/imported.mp4';

      const result = await storage.importFile(sourcePath, key);
      expect(result.sizeBytes).toBe(14);

      const storedPath = join(baseDir, key);
      const storedInfo = await stat(storedPath);
      expect(storedInfo.ino).toBe(sourceInfo.ino);
      expect(await readFile(storedPath, 'utf8')).toBe('imported bytes');
      // The original is the same inode, so it must still exist untouched.
      expect(await readFile(sourcePath, 'utf8')).toBe('imported bytes');
      expect(await readdir(storage.stagingDir)).toEqual([]);
    });

    it('rejects a non-absolute source path', async () => {
      await expect(storage.importFile('relative.mp4', 'sources/vs_14/x.mp4')).rejects.toThrow(
        ValidationError,
      );
    });

    it('rejects a symlinked source', async () => {
      const targetPath = join(baseDir, 'import-target.mp4');
      await writeFile(targetPath, 'target');
      const linkPath = join(baseDir, 'import-link.mp4');
      await symlink(targetPath, linkPath);

      await expect(
        storage.importFile(linkPath, 'sources/vs_14/linked.mp4'),
      ).rejects.toThrow(/symlink/);
    });

    it('rejects a directory source', async () => {
      const directory = join(baseDir, 'import-dir');
      await mkdir(directory);

      await expect(
        storage.importFile(directory, 'sources/vs_14/dir.mp4'),
      ).rejects.toThrow(/not a regular file/);
    });
  });
});
