import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ValidationError } from '../errors';
import { listImportCandidates, resolveImportPath } from './import-path';

describe('resolveImportPath', () => {
  let baseDir: string;
  let root: string;

  beforeEach(async () => {
    // realpath: on macOS the temp dir is a symlink (/var -> /private/var).
    baseDir = await realpath(await mkdtemp(join(tmpdir(), 'clipmik-import-path-')));
    root = join(baseDir, 'root');
    await mkdir(root, { recursive: true });
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it('accepts a regular file strictly inside a root', async () => {
    const filePath = join(root, 'video.mp4');
    await writeFile(filePath, 'video bytes');

    const result = await resolveImportPath(filePath, [root]);
    expect(result.path).toBe(filePath);
    expect(result.sizeBytes).toBe(11);
  });

  it('rejects a traversal that resolves outside the root', async () => {
    const outside = join(baseDir, 'outside.mp4');
    await writeFile(outside, 'outside');

    await expect(resolveImportPath(join(root, '..', 'outside.mp4'), [root])).rejects.toThrow(
      /outside the allowed import directories/,
    );
  });

  it('rejects a symlink inside the root that points outside', async () => {
    const outside = join(baseDir, 'outside.mp4');
    await writeFile(outside, 'outside');
    const link = join(root, 'escape.mp4');
    await symlink(outside, link);

    await expect(resolveImportPath(link, [root])).rejects.toThrow(
      /outside the allowed import directories/,
    );
  });

  it('accepts a symlink inside the root that points inside and returns its realpath', async () => {
    const target = join(root, 'real.mp4');
    await writeFile(target, 'inside');
    const link = join(root, 'link.mp4');
    await symlink(target, link);

    const result = await resolveImportPath(link, [root]);
    expect(result.path).toBe(target);
    expect(result.sizeBytes).toBe(6);
  });

  it('rejects a directory', async () => {
    const directory = join(root, 'folder');
    await mkdir(directory);

    await expect(resolveImportPath(directory, [root])).rejects.toThrow(/not a regular file/);
  });

  it('rejects an empty file', async () => {
    const filePath = join(root, 'empty.mp4');
    await writeFile(filePath, '');

    await expect(resolveImportPath(filePath, [root])).rejects.toThrow(/empty/);
  });

  it('rejects a relative path', async () => {
    await expect(resolveImportPath('video.mp4', [root])).rejects.toThrow(
      /Path must be absolute/,
    );
  });

  it('rejects missing files', async () => {
    await expect(resolveImportPath(join(root, 'missing.mp4'), [root])).rejects.toThrow(
      /File not found/,
    );
  });

  it('ignores roots that do not exist', async () => {
    const filePath = join(root, 'video.mp4');
    await writeFile(filePath, 'video');

    const result = await resolveImportPath(filePath, [join(baseDir, 'missing-root'), root]);
    expect(result.path).toBe(filePath);
  });

  it('rejects inputs that are not absolute non-empty strings', async () => {
    await expect(resolveImportPath('', [root])).rejects.toBeInstanceOf(ValidationError);
    await expect(resolveImportPath('nope.mp4', [root])).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('listImportCandidates', () => {
  let baseDir: string;
  let root: string;

  beforeEach(async () => {
    baseDir = await realpath(await mkdtemp(join(tmpdir(), 'clipmik-import-list-')));
    root = join(baseDir, 'root');
    await mkdir(root, { recursive: true });
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it('honours depth, extensions, and dot-entry skipping', async () => {
    await writeFile(join(root, 'root.mp4'), 'root');
    await writeFile(join(root, 'notes.txt'), 'text');
    await mkdir(join(root, '.hidden'));
    await writeFile(join(root, '.hidden', 'secret.mp4'), 'hidden');
    await writeFile(join(root, '.dot.mp4'), 'hidden');
    await mkdir(join(root, 'one'));
    await writeFile(join(root, 'one', 'level1.mp4'), 'one');
    await mkdir(join(root, 'one', 'two'));
    await writeFile(join(root, 'one', 'two', 'level2.mp4'), 'two');

    const shallow = await listImportCandidates([root], { maxDepth: 1, extensions: ['mp4'] });
    expect(shallow.map((entry) => entry.name).sort()).toEqual(['level1.mp4', 'root.mp4']);

    const deep = await listImportCandidates([root], { maxDepth: 2, extensions: ['mp4'] });
    expect(deep.map((entry) => entry.name).sort()).toEqual([
      'level1.mp4',
      'level2.mp4',
      'root.mp4',
    ]);
  });

  it('skips symlinks and missing roots', async () => {
    await writeFile(join(root, 'real.mp4'), 'real');
    const outside = join(baseDir, 'outside.mp4');
    await writeFile(outside, 'outside');
    await symlink(outside, join(root, 'link.mp4'));

    const entries = await listImportCandidates([join(baseDir, 'missing'), root], {
      extensions: ['mp4'],
    });
    expect(entries.map((entry) => entry.name)).toEqual(['real.mp4']);
  });

  it('sorts newest first and caps the result', async () => {
    const oldFile = join(root, 'old.mp4');
    const newFile = join(root, 'new.mp4');
    await writeFile(oldFile, 'old');
    await writeFile(newFile, 'new');
    await utimes(oldFile, new Date(1_000), new Date(1_000));
    await utimes(newFile, new Date(2_000), new Date(2_000));

    const entries = await listImportCandidates([root], { extensions: ['mp4'] });
    expect(entries.map((entry) => entry.name)).toEqual(['new.mp4', 'old.mp4']);

    const capped = await listImportCandidates([root], { extensions: ['mp4'], maxEntries: 1 });
    expect(capped).toHaveLength(1);
    expect(capped[0]?.name).toBe('new.mp4');
  });
});
