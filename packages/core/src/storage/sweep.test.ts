import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  access,
  mkdir,
  mkdtemp,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ValidationError } from '../errors';
import { sweepStaging } from './sweep';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: vi.fn(actual.stat),
  };
});

const statMock = vi.mocked(stat);

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe('sweepStaging', () => {
  let baseDir: string;

  afterEach(async () => {
    statMock.mockReset();
    if (baseDir !== undefined) {
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it('removes stale files and keeps fresh ones', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    const stagingDir = join(baseDir, '.staging');
    await mkdir(stagingDir, { recursive: true });

    const oldFile = join(stagingDir, 'old.part');
    const freshFile = join(stagingDir, 'fresh.part');
    await writeFile(oldFile, 'old');
    await writeFile(freshFile, 'fresh');

    const now = Date.now();
    const oldTime = new Date(now - 10_000);
    await utimes(oldFile, oldTime, oldTime);

    const result = await sweepStaging(baseDir, 5_000, now);

    expect(result.removed).toEqual([oldFile]);
    expect(result.kept).toBe(1);
    expect(await exists(oldFile)).toBe(false);
    expect(await exists(freshFile)).toBe(true);
    expect((await stat(stagingDir)).isDirectory()).toBe(true);
  });

  it('removes a file whose age equals the TTL exactly', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    const stagingDir = join(baseDir, '.staging');
    await mkdir(stagingDir, { recursive: true });
    const file = join(stagingDir, 'boundary.part');
    await writeFile(file, 'boundary');

    const ttlMs = 5_000;
    const initial = await stat(file);
    const sweepNow = initial.mtimeMs + ttlMs;

    const result = await sweepStaging(baseDir, ttlMs, sweepNow);
    expect(result.removed).toEqual([file]);
  });

  it('keeps files fresher than the TTL boundary', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    const stagingDir = join(baseDir, '.staging');
    await mkdir(stagingDir, { recursive: true });
    const file = join(stagingDir, 'fresh-boundary.part');
    await writeFile(file, 'fresh');

    const ttlMs = 5_000;
    const initial = await stat(file);
    const sweepNow = initial.mtimeMs + ttlMs - 1;

    const result = await sweepStaging(baseDir, ttlMs, sweepNow);
    expect(result.removed).toEqual([]);
    expect(result.kept).toBe(1);
    expect(await exists(file)).toBe(true);
  });

  it('skips active upload paths', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    const stagingDir = join(baseDir, '.staging');
    await mkdir(stagingDir, { recursive: true });
    const activeFile = join(stagingDir, 'active.part');
    await writeFile(activeFile, 'uploading');

    const now = Date.now();
    const oldTime = new Date(now - 60_000);
    await utimes(activeFile, oldTime, oldTime);

    const result = await sweepStaging(baseDir, 1_000, now, {
      activePaths: new Set([activeFile]),
    });
    expect(result.removed).toEqual([]);
    expect(result.kept).toBe(1);
    expect(await exists(activeFile)).toBe(true);
  });

  it('resolves relative active paths against baseDir', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    const stagingDir = join(baseDir, '.staging');
    await mkdir(stagingDir, { recursive: true });
    const activeFile = join(stagingDir, 'relative-active.part');
    await writeFile(activeFile, 'uploading');

    const now = Date.now();
    const oldTime = new Date(now - 60_000);
    await utimes(activeFile, oldTime, oldTime);

    const result = await sweepStaging(baseDir, 1_000, now, {
      activePaths: new Set([join('.staging', 'relative-active.part')]),
    });
    expect(result.removed).toEqual([]);
    expect(await exists(activeFile)).toBe(true);
  });

  it('skips a file whose mtime changed between scan and unlink', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    const stagingDir = join(baseDir, '.staging');
    await mkdir(stagingDir, { recursive: true });
    const file = join(stagingDir, 'writing.part');
    await writeFile(file, 'writing');

    const now = Date.now();
    statMock.mockResolvedValueOnce({ mtimeMs: now - 60_000 } as unknown as Awaited<
      ReturnType<typeof stat>
    >);
    statMock.mockResolvedValueOnce({ mtimeMs: now - 30_000 } as unknown as Awaited<
      ReturnType<typeof stat>
    >);

    const result = await sweepStaging(baseDir, 1_000, now);
    expect(result.removed).toEqual([]);
    expect(result.kept).toBe(1);
    expect(await exists(file)).toBe(true);
  });

  it('does not follow a symlinked .staging directory', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    const realDir = join(baseDir, 'real-staging');
    await mkdir(realDir);
    const realFile = join(realDir, 'old.part');
    await writeFile(realFile, 'old');
    const oldTime = new Date(Date.now() - 60_000);
    await utimes(realFile, oldTime, oldTime);
    await symlink(realDir, join(baseDir, '.staging'));

    const warnings: string[] = [];
    const result = await sweepStaging(baseDir, 1_000, Date.now(), {
      onWarn: (message) => warnings.push(message),
    });

    expect(result.removed).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/not a real directory/);
    expect(await exists(realFile)).toBe(true);
  });

  it('ignores a throwing onWarn callback', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    await symlink(join(baseDir, 'missing-target'), join(baseDir, '.staging'));

    const result = await sweepStaging(baseDir, 1_000, Date.now(), {
      onWarn: () => {
        throw new Error('warn sink failed');
      },
    });

    expect(result).toEqual({ removed: [], kept: 0 });
  });

  it('leaves nested directories and symlinked files untouched', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    const stagingDir = join(baseDir, '.staging');
    const nested = join(stagingDir, 'nested');
    await mkdir(nested, { recursive: true });
    const nestedFile = join(nested, 'old.part');
    await writeFile(nestedFile, 'old');

    const target = join(baseDir, 'real-target.part');
    await writeFile(target, 'target');
    const linkedFile = join(stagingDir, 'linked.part');
    await symlink(target, linkedFile);

    const oldTime = new Date(Date.now() - 60_000);
    await utimes(nestedFile, oldTime, oldTime);
    await utimes(target, oldTime, oldTime);

    const result = await sweepStaging(baseDir, 1_000);
    expect(result.removed).toEqual([]);
    expect(await exists(nestedFile)).toBe(true);
    expect(await exists(linkedFile)).toBe(true);
    expect(await exists(target)).toBe(true);
  });

  it('returns empty when the staging directory does not exist', async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-'));
    await expect(sweepStaging(baseDir, 1_000)).resolves.toEqual({ removed: [], kept: 0 });
  });

  it('rejects invalid TTL, base directory, and now values', async () => {
    await expect(sweepStaging('/tmp', -1)).rejects.toThrow(ValidationError);
    await expect(sweepStaging('', 1_000)).rejects.toThrow(ValidationError);
    await expect(sweepStaging('/tmp', 1_000, Number.NaN)).rejects.toThrow(ValidationError);
  });
});
