import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Logger, Storage } from '@clipmik/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clipDownloadName,
  createClip,
  getHealth,
  importSource,
  serveClip,
  streamSource,
  type WebDeps,
  type WebQueue,
} from '../src/server/handlers';
import type { ClipRow, SourceRow, WebRepository } from '../src/server/repository';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'clipmik-handlers-'));
  tempDirs.push(dir);
  return dir;
}

function makeSourceRow(overrides: Partial<SourceRow> & Pick<SourceRow, 'id'>): SourceRow {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    title: 'Recording',
    originalFilename: 'clip.mp4',
    storageKey: `sources/${overrides.id}/clip.mp4`,
    mimeType: 'video/mp4',
    sizeBytes: BigInt(1000),
    durationMs: 10_000,
    width: 1920,
    height: 1080,
    status: 'READY',
    error: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeClipRow(overrides: Partial<ClipRow> & Pick<ClipRow, 'id'>): ClipRow {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    videoSourceId: 'src-1',
    title: 'Clip',
    startMs: 0,
    endMs: 1000,
    preset: 'vertical-9x16',
    status: 'COMPLETED',
    progress: 100,
    attempts: 0,
    queueJobId: null,
    outputStorageKey: 'clips/clip-1/vertical-9x16.mp4',
    outputSizeBytes: BigInt(10),
    outputDurationMs: 1000,
    error: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function makeFlv(): Buffer {
  return Buffer.concat([
    Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09]),
    Buffer.alloc(64),
  ]);
}

interface Harness {
  deps: WebDeps;
  sources: Map<string, SourceRow>;
  clips: Map<string, ClipRow>;
  storageImport: ReturnType<typeof vi.fn>;
  storageDelete: ReturnType<typeof vi.fn>;
  storageLocalPath: ReturnType<typeof vi.fn>;
  storageStat: ReturnType<typeof vi.fn>;
  enqueueProbe: ReturnType<typeof vi.fn>;
  enqueueRender: ReturnType<typeof vi.fn>;
  pingQueue: ReturnType<typeof vi.fn>;
}

function createHarness(importDirs: string[]): Harness {
  const sources = new Map<string, SourceRow>();
  const clips = new Map<string, ClipRow>();

  const repository: WebRepository = {
    ping: vi.fn(async () => undefined),
    listSources: vi.fn(async (limit: number) => [...sources.values()].slice(0, limit)),
    getSource: vi.fn(async (id: string) => sources.get(id) ?? null),
    createSource: vi.fn(async (data) => {
      const row = makeSourceRow({
        id: data.id,
        title: data.title,
        originalFilename: data.originalFilename,
        storageKey: data.storageKey,
        mimeType: data.mimeType,
        sizeBytes: BigInt(data.sizeBytes),
        durationMs: null,
        width: null,
        height: null,
        status: 'PROCESSING',
      });
      sources.set(row.id, row);
      return row;
    }),
    failProcessingSource: vi.fn(async (id: string, message: string) => {
      const row = sources.get(id);
      if (row === undefined || row.status !== 'PROCESSING') {
        return 0;
      }
      sources.set(id, { ...row, status: 'FAILED', error: message, updatedAt: new Date() });
      return 1;
    }),
    listClips: vi.fn(
      async (filter: { videoSourceId?: string }, limit: number) =>
        [...clips.values()]
          .filter(
            (clip) =>
              filter.videoSourceId === undefined ||
              clip.videoSourceId === filter.videoSourceId,
          )
          .slice(0, limit),
    ),
    getClip: vi.fn(async (id: string) => clips.get(id) ?? null),
    createClip: vi.fn(async (data) => {
      const row = makeClipRow({
        id: data.id,
        videoSourceId: data.videoSourceId,
        title: data.title,
        startMs: data.startMs,
        endMs: data.endMs,
        preset: data.preset,
        queueJobId: data.queueJobId,
        status: 'QUEUED',
      });
      clips.set(row.id, row);
      return row;
    }),
    failQueuedClip: vi.fn(async (id: string, message: string) => {
      const row = clips.get(id);
      if (row === undefined || row.status !== 'QUEUED') {
        return 0;
      }
      clips.set(id, {
        ...row,
        status: 'FAILED',
        progress: 0,
        error: message,
        finishedAt: new Date(),
        updatedAt: new Date(),
      });
      return 1;
    }),
  };

  const storageImport = vi.fn(async (_sourcePath: string, _key: string) => ({
    sizeBytes: 1,
  }));
  const storageDelete = vi.fn(async (_key: string) => undefined);
  const storageLocalPath = vi.fn(async (_key: string): Promise<string> => {
    throw new Error('not configured');
  });
  const storageStat = vi.fn(async (_key: string): Promise<{ sizeBytes: number } | null> => null);

  const storage: Storage = {
    ensureReady: vi.fn(async () => undefined),
    createStagingPath: vi.fn(async (prefix: string) => join(prefix, 'staging')),
    commitFile: vi.fn(async () => ({ sizeBytes: 0 })),
    get: vi.fn(async () => {
      throw new Error('not used');
    }),
    stat: storageStat,
    delete: storageDelete,
    localPath: storageLocalPath,
    importFile: storageImport,
  };

  const enqueueProbe = vi.fn(async (_sourceId: string) => undefined);
  const enqueueRender = vi.fn(async (_clipId: string) => undefined);
  const pingQueue = vi.fn(async () => undefined);
  const queue: WebQueue = {
    enqueueProbe,
    enqueueRender,
    ping: pingQueue,
  };

  const logger: Logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(() => logger),
  };

  let counter = 0;
  const deps: WebDeps = {
    repository,
    storage,
    queue,
    config: {
      importDirs,
      minClipDurationMs: 500,
      maxClipDurationSeconds: 3600,
    },
    logger,
    newId: () => `id-${++counter}`,
  };

  return {
    deps,
    sources,
    clips,
    storageImport,
    storageDelete,
    storageLocalPath,
    storageStat,
    enqueueProbe,
    enqueueRender,
    pingQueue,
  };
}

let tmpRoot: string;

beforeEach(async () => {
  tmpRoot = await makeTempDir();
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('getHealth', () => {
  it('reports ok when both dependencies respond', async () => {
    const { deps } = createHarness([tmpRoot]);

    const result = await getHealth(deps);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ status: 'ok', db: 'ok', redis: 'ok' });
  });

  it('reports degraded with db error when the repository ping fails', async () => {
    const { deps } = createHarness([tmpRoot]);
    vi.spyOn(deps.repository, 'ping').mockRejectedValueOnce(new Error('db down'));

    const result = await getHealth(deps);

    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ status: 'degraded', db: 'error' });
  });
});

describe('importSource', () => {
  it('rejects a body missing its path with 400', async () => {
    const { deps } = createHarness([tmpRoot]);

    await expect(importSource(deps, {})).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
  });

  it('rejects a path outside the configured import roots', async () => {
    const { deps } = createHarness([tmpRoot]);
    const outsideDir = await makeTempDir();
    const outsidePath = join(outsideDir, 'outside.flv');
    await writeFile(outsidePath, makeFlv());

    await expect(importSource(deps, { path: outsidePath })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_IMPORT_PATH',
    });
  });

  it('rejects a non-video file inside an import root with 415', async () => {
    const { deps } = createHarness([tmpRoot]);
    const textPath = join(tmpRoot, 'notes.txt');
    await writeFile(textPath, 'not a video');

    await expect(importSource(deps, { path: textPath })).rejects.toMatchObject({
      status: 415,
      code: 'UNSUPPORTED_CONTAINER',
    });
  });

  it('imports a minimal FLV file and queues its probe', async () => {
    const { deps, storageImport, enqueueProbe, sources } = createHarness([tmpRoot]);
    const flv = makeFlv();
    const flvPath = join(tmpRoot, 'recording.flv');
    await writeFile(flvPath, flv);
    storageImport.mockResolvedValueOnce({ sizeBytes: flv.length });

    const dto = await importSource(deps, { path: flvPath });

    expect(dto.id).toBe('id-1');
    expect(dto.status).toBe('PROCESSING');
    expect(storageImport).toHaveBeenCalledWith(
      await realpath(flvPath),
      expect.stringMatching(/^sources\/id-1\//),
    );
    expect(enqueueProbe).toHaveBeenCalledWith('id-1');
    expect(sources.get('id-1')?.status).toBe('PROCESSING');
  });

  it('marks the source FAILED when the probe cannot be queued', async () => {
    const { deps, storageImport, enqueueProbe, sources } = createHarness([tmpRoot]);
    const flv = makeFlv();
    const flvPath = join(tmpRoot, 'recording.flv');
    await writeFile(flvPath, flv);
    storageImport.mockResolvedValueOnce({ sizeBytes: flv.length });
    enqueueProbe.mockRejectedValueOnce(new Error('redis down'));

    await expect(importSource(deps, { path: flvPath })).rejects.toMatchObject({
      status: 503,
      code: 'ENQUEUE_FAILED',
    });
    expect(sources.get('id-1')?.status).toBe('FAILED');
  });

  it('deletes the imported object and rethrows when createSource fails', async () => {
    const { deps, storageImport, storageDelete } = createHarness([tmpRoot]);
    const flv = makeFlv();
    const flvPath = join(tmpRoot, 'recording.flv');
    await writeFile(flvPath, flv);
    storageImport.mockResolvedValueOnce({ sizeBytes: flv.length });
    const failure = new Error('db write failed');
    vi.spyOn(deps.repository, 'createSource').mockRejectedValueOnce(failure);

    await expect(importSource(deps, { path: flvPath })).rejects.toBe(failure);
    expect(storageDelete).toHaveBeenCalledWith(expect.stringMatching(/^sources\/id-1\//));
  });
});

describe('createClip', () => {
  const baseBody = {
    videoSourceId: 'src-ready',
    title: 'My Clip',
    start: '0',
    end: '1',
    preset: 'vertical-9x16',
  };

  it('rejects an unknown source with 404', async () => {
    const { deps } = createHarness([tmpRoot]);

    await expect(
      createClip(deps, { ...baseBody, videoSourceId: 'missing' }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('rejects a source that is still processing with 409', async () => {
    const { deps, sources } = createHarness([tmpRoot]);
    sources.set(
      'src-ready',
      makeSourceRow({ id: 'src-ready', status: 'PROCESSING', durationMs: 10_000 }),
    );

    await expect(createClip(deps, baseBody)).rejects.toMatchObject({
      status: 409,
      code: 'SOURCE_NOT_READY',
    });
  });

  it('rejects an end past the video duration with a field error', async () => {
    const { deps, sources } = createHarness([tmpRoot]);
    sources.set('src-ready', makeSourceRow({ id: 'src-ready', durationMs: 10_000 }));

    await expect(
      createClip(deps, { ...baseBody, start: '0', end: '11' }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      fields: { end: expect.any(String) },
    });
  });

  it('rejects an end at or before the start', async () => {
    const { deps, sources } = createHarness([tmpRoot]);
    sources.set('src-ready', makeSourceRow({ id: 'src-ready', durationMs: 10_000 }));

    await expect(
      createClip(deps, { ...baseBody, start: '5', end: '2' }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      fields: { end: expect.any(String) },
    });
  });

  it('creates a QUEUED clip and queues its render', async () => {
    const { deps, sources, clips, enqueueRender } = createHarness([tmpRoot]);
    sources.set('src-ready', makeSourceRow({ id: 'src-ready', durationMs: 10_000 }));

    const dto = await createClip(deps, baseBody);

    expect(dto.status).toBe('QUEUED');
    expect(dto.id).toBe('id-1');
    expect(clips.get('id-1')?.queueJobId).toBe('render-id-1');
    expect(enqueueRender).toHaveBeenCalledWith('id-1');
  });

  it('defaults the preset when it is omitted', async () => {
    const { deps, sources } = createHarness([tmpRoot]);
    sources.set('src-ready', makeSourceRow({ id: 'src-ready', durationMs: 10_000 }));
    const { preset: _preset, ...bodyWithoutPreset } = baseBody;

    const dto = await createClip(deps, bodyWithoutPreset);

    expect(dto.preset).toBe('vertical-9x16');
  });

  it('marks the clip FAILED when the render cannot be queued', async () => {
    const { deps, sources, clips, enqueueRender } = createHarness([tmpRoot]);
    sources.set('src-ready', makeSourceRow({ id: 'src-ready', durationMs: 10_000 }));
    enqueueRender.mockRejectedValueOnce(new Error('redis down'));

    await expect(createClip(deps, baseBody)).rejects.toMatchObject({
      status: 503,
      code: 'CLIP_ENQUEUE_FAILED',
    });
    expect(clips.get('id-1')?.status).toBe('FAILED');
  });
});

describe('serveClip', () => {
  it('returns 404 for a missing clip', async () => {
    const { deps } = createHarness([tmpRoot]);

    await expect(
      serveClip(deps, 'missing', new Request('http://127.0.0.1:3000/api/clips/missing'), 'inline'),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('returns 409 while the clip is not completed', async () => {
    const { deps, clips } = createHarness([tmpRoot]);
    clips.set('clip-1', makeClipRow({ id: 'clip-1', status: 'RUNNING' }));

    await expect(
      serveClip(deps, 'clip-1', new Request('http://127.0.0.1:3000/api/clips/clip-1'), 'inline'),
    ).rejects.toMatchObject({ status: 409, code: 'CLIP_NOT_READY' });
  });

  it('serves a completed clip from local storage as an attachment', async () => {
    const { deps, clips, storageLocalPath, storageStat } = createHarness([tmpRoot]);
    const clipBytes = Buffer.from('fake-mp4-bytes');
    const clipPath = join(tmpRoot, 'clip.mp4');
    await writeFile(clipPath, clipBytes);
    storageLocalPath.mockResolvedValueOnce(clipPath);
    storageStat.mockResolvedValueOnce({ sizeBytes: clipBytes.length });
    clips.set('clip-1', makeClipRow({ id: 'clip-1', status: 'COMPLETED' }));

    const response = await serveClip(
      deps,
      'clip-1',
      new Request('http://127.0.0.1:3000/api/clips/clip-1'),
      'attachment',
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('content-disposition')?.startsWith('attachment;')).toBe(true);
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(clipBytes)).toBe(true);
  });
});

describe('streamSource', () => {
  it('returns 404 for a missing source', async () => {
    const { deps } = createHarness([tmpRoot]);

    await expect(
      streamSource(deps, 'missing', new Request('http://127.0.0.1:3000/api/sources/missing/stream')),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('returns 404 FILE_MISSING when localPath rejects', async () => {
    const { deps, sources, storageLocalPath } = createHarness([tmpRoot]);
    sources.set('src-1', makeSourceRow({ id: 'src-1' }));
    storageLocalPath.mockRejectedValueOnce(new Error('gone'));

    await expect(
      streamSource(deps, 'src-1', new Request('http://127.0.0.1:3000/api/sources/src-1/stream')),
    ).rejects.toMatchObject({ status: 404, code: 'FILE_MISSING' });
  });
});

describe('clipDownloadName', () => {
  it('slugifies a title and appends the id prefix', () => {
    expect(clipDownloadName({ id: 'abcdef123456', title: 'My Clip! #1' })).toBe(
      'my-clip-1-abcdef12.mp4',
    );
  });

  it('falls back to "clip" when the title has no usable characters', () => {
    expect(clipDownloadName({ id: 'abcdef123456', title: '!!!' })).toBe('clip-abcdef12.mp4');
  });
});
