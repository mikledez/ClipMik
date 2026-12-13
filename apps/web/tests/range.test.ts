import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseRange, serveFile } from '../src/server/range';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'clipmik-range-'));
  tempDirs.push(dir);
  return dir;
}

function makeBytes(size: number): Buffer {
  return Buffer.from(Array.from({ length: size }, (_, index) => index % 256));
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('parseRange', () => {
  it('returns none when there is no Range header', () => {
    expect(parseRange(null, 1000)).toEqual({ kind: 'none' });
  });

  it('parses a normal closed range', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({
      kind: 'range',
      range: { start: 0, end: 99 },
    });
  });

  it('parses an open-ended range', () => {
    expect(parseRange('bytes=900-', 1000)).toEqual({
      kind: 'range',
      range: { start: 900, end: 999 },
    });
  });

  it('parses a suffix range', () => {
    expect(parseRange('bytes=-100', 1000)).toEqual({
      kind: 'range',
      range: { start: 900, end: 999 },
    });
  });

  it('clamps an oversized suffix range to the start of the file', () => {
    expect(parseRange('bytes=-2000', 1000)).toEqual({
      kind: 'range',
      range: { start: 0, end: 999 },
    });
  });

  it('clamps an end beyond the resource size', () => {
    expect(parseRange('bytes=990-2000', 1000)).toEqual({
      kind: 'range',
      range: { start: 990, end: 999 },
    });
  });

  it('marks a range starting past the end as unsatisfiable', () => {
    expect(parseRange('bytes=1000-', 1000)).toEqual({ kind: 'unsatisfiable' });
  });

  it('marks a zero-length suffix as unsatisfiable', () => {
    expect(parseRange('bytes=-0', 1000)).toEqual({ kind: 'unsatisfiable' });
  });

  it('ignores a reversed range', () => {
    expect(parseRange('bytes=5-2', 1000)).toEqual({ kind: 'none' });
  });

  it('ignores multi-range requests', () => {
    expect(parseRange('bytes=0-1,5-6', 1000)).toEqual({ kind: 'none' });
  });

  it('ignores non-byte units', () => {
    expect(parseRange('items=0-1', 1000)).toEqual({ kind: 'none' });
  });

  it('ignores a range with no numbers', () => {
    expect(parseRange('bytes=-', 1000)).toEqual({ kind: 'none' });
  });
});

describe('serveFile', () => {
  async function setupFile(): Promise<{ dir: string; path: string; bytes: Buffer }> {
    const dir = await makeTempDir();
    const path = join(dir, 'video.bin');
    const bytes = makeBytes(1000);
    await writeFile(path, bytes);
    return { dir, path: await realpath(path), bytes };
  }

  it('serves a full 200 response without a range', async () => {
    const { path, bytes } = await setupFile();

    const response = await serveFile({
      path,
      sizeBytes: bytes.length,
      contentType: 'video/mp4',
      rangeHeader: null,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('1000');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(bytes)).toBe(true);
  });

  it('serves a 206 response for a byte range', async () => {
    const { path, bytes } = await setupFile();

    const response = await serveFile({
      path,
      sizeBytes: bytes.length,
      contentType: 'video/mp4',
      rangeHeader: 'bytes=10-19',
    });

    expect(response.status).toBe(206);
    expect(response.headers.get('content-length')).toBe('10');
    expect(response.headers.get('content-range')).toBe('bytes 10-19/1000');
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(bytes.subarray(10, 20))).toBe(true);
  });

  it('returns 416 for an unsatisfiable range', async () => {
    const { path, bytes } = await setupFile();

    const response = await serveFile({
      path,
      sizeBytes: bytes.length,
      contentType: 'video/mp4',
      rangeHeader: 'bytes=1000-',
    });

    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe('bytes */1000');
  });

  it('sends headers but no body for a HEAD request', async () => {
    const { path, bytes } = await setupFile();

    const response = await serveFile({
      path,
      sizeBytes: bytes.length,
      contentType: 'video/mp4',
      rangeHeader: null,
      method: 'HEAD',
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('1000');
    expect(response.body).toBeNull();
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  it('marks a download with a Content-Disposition attachment header', async () => {
    const { path, bytes } = await setupFile();

    const response = await serveFile({
      path,
      sizeBytes: bytes.length,
      contentType: 'video/mp4',
      rangeHeader: null,
      downloadName: 'My Clip.mp4',
    });

    expect(response.headers.get('content-disposition')?.startsWith('attachment;')).toBe(true);
  });

  it('refuses to follow a symlink', async () => {
    const { dir, path, bytes } = await setupFile();
    const linkPath = join(dir, 'link.bin');
    await symlink(path, linkPath);

    await expect(
      serveFile({
        path: linkPath,
        sizeBytes: bytes.length,
        contentType: 'video/mp4',
        rangeHeader: null,
      }),
    ).rejects.toMatchObject({ code: 'ELOOP' });
  });
});
