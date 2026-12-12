import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sweepTempDir } from '../src/temp-sweep';

describe('sweepTempDir', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'clipmik-sweep-test-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('removes only old probe-*.media files', async () => {
    const now = Date.UTC(2026, 0, 1);
    const ttlMs = 60_000;
    const old = new Date(now - ttlMs - 1_000);

    const oldProbe = join(dir, 'probe-old.media');
    const freshProbe = join(dir, 'probe-fresh.media');
    const otherMedia = join(dir, 'other.media');
    const oldWrongExtension = join(dir, 'probe-old.mp4');

    await writeFile(oldProbe, 'old');
    await writeFile(freshProbe, 'fresh');
    await writeFile(otherMedia, 'other');
    await writeFile(oldWrongExtension, 'wrong');

    await utimes(oldProbe, old, old);
    const fresh = new Date(now);
    await utimes(freshProbe, fresh, fresh);

    const result = await sweepTempDir(dir, ttlMs, now);

    expect(result).toEqual({ removed: 1, kept: 1 });
    expect((await readdir(dir)).sort()).toEqual(
      ['other.media', 'probe-fresh.media', 'probe-old.mp4'].sort(),
    );
  });

  it('is a no-op when the directory does not exist', async () => {
    const result = await sweepTempDir(join(dir, 'missing'), 60_000);

    expect(result).toEqual({ removed: 0, kept: 0 });
  });
});
