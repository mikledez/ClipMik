import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  createPrismaClient,
  type PrismaClient,
} from '../src/index.ts';

const connectionString = process.env.TEST_DATABASE_URL;

if (!connectionString) {
  throw new Error(
    'TEST_DATABASE_URL is required for database tests (`pnpm test:db`).',
  );
}

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function sourceData(suffix: string, storageKey: string) {
  return {
    title: `DB test source ${suffix}`,
    originalFilename: `db-test-${suffix}.mp4`,
    storageKey,
    mimeType: 'video/mp4',
    sizeBytes: 123_456_789n,
    durationMs: 12_000,
    width: 1920,
    height: 1080,
  };
}

describe('Prisma client', () => {
  let prisma: PrismaClient;
  const sourceIds: string[] = [];

  beforeAll(() => {
    prisma = createPrismaClient({ databaseUrl: connectionString });
  });

  afterEach(async () => {
    if (sourceIds.length > 0) {
      await prisma.clip.deleteMany({
        where: { videoSourceId: { in: sourceIds } },
      });
      await prisma.videoSource.deleteMany({
        where: { id: { in: sourceIds } },
      });
      sourceIds.length = 0;
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('creates and reads a video source and clip, then cascades deletes', async () => {
    const suffix = uniqueSuffix();

    const source = await prisma.videoSource.create({
      data: {
        ...sourceData(suffix, `db-tests/${suffix}/source.mp4`),
        status: 'READY',
      },
    });
    sourceIds.push(source.id);

    expect(source.status).toBe('READY');
    expect(source.sizeBytes).toBe(123_456_789n);

    const clip = await prisma.clip.create({
      data: {
        videoSourceId: source.id,
        title: `DB test clip ${suffix}`,
        startMs: 1_000,
        endMs: 6_000,
        outputSizeBytes: 4_096n,
      },
    });

    expect(clip.videoSourceId).toBe(source.id);
    expect(clip.status).toBe('QUEUED');
    expect(clip.preset).toBe('vertical-9x16');
    expect(clip.progress).toBe(0);
    expect(clip.attempts).toBe(0);
    expect(clip.outputSizeBytes).toBe(4_096n);

    const loadedSource = await prisma.videoSource.findUnique({
      where: { id: source.id },
      include: { clips: true },
    });

    expect(loadedSource).not.toBeNull();
    expect(loadedSource?.sizeBytes).toBe(123_456_789n);
    expect(loadedSource?.clips).toHaveLength(1);
    expect(loadedSource?.clips[0]?.id).toBe(clip.id);
    expect(loadedSource?.clips[0]?.outputSizeBytes).toBe(4_096n);

    const loadedClip = await prisma.clip.findUnique({
      where: { id: clip.id },
      include: { videoSource: true },
    });

    expect(loadedClip?.videoSource.id).toBe(source.id);
    expect(loadedClip?.videoSource.title).toBe(`DB test source ${suffix}`);

    await prisma.videoSource.delete({ where: { id: source.id } });
    sourceIds.length = 0;

    const deletedClip = await prisma.clip.findUnique({
      where: { id: clip.id },
    });
    const deletedSource = await prisma.videoSource.findUnique({
      where: { id: source.id },
    });

    expect(deletedClip).toBeNull();
    expect(deletedSource).toBeNull();
  });

  it('defaults status to PROCESSING and persists error', async () => {
    const suffix = uniqueSuffix();

    const source = await prisma.videoSource.create({
      data: {
        ...sourceData(suffix, `db-tests/${suffix}/processing.mp4`),
        error: 'FFprobe could not read the file',
      },
    });
    sourceIds.push(source.id);

    expect(source.status).toBe('PROCESSING');
    expect(source.error).toBe('FFprobe could not read the file');

    const loaded = await prisma.videoSource.findUnique({
      where: { id: source.id },
    });

    expect(loaded?.status).toBe('PROCESSING');
    expect(loaded?.error).toBe('FFprobe could not read the file');
  });

  it('rejects duplicate storage keys', async () => {
    const suffix = uniqueSuffix();
    const storageKey = `db-tests/${suffix}/duplicate.mp4`;

    const source = await prisma.videoSource.create({
      data: sourceData(suffix, storageKey),
    });
    sourceIds.push(source.id);

    await expect(
      prisma.videoSource.create({
        data: sourceData(`${suffix}-dup`, storageKey),
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rejects duplicate queue job ids', async () => {
    const suffix = uniqueSuffix();

    const source = await prisma.videoSource.create({
      data: sourceData(suffix, `db-tests/${suffix}/queue.mp4`),
    });
    sourceIds.push(source.id);

    const queueJobId = `queue-${suffix}`;

    await prisma.clip.create({
      data: {
        videoSourceId: source.id,
        title: `DB test clip ${suffix}`,
        startMs: 0,
        endMs: 1_000,
        queueJobId,
      },
    });

    await expect(
      prisma.clip.create({
        data: {
          videoSourceId: source.id,
          title: `DB test clip duplicate ${suffix}`,
          startMs: 1_000,
          endMs: 2_000,
          queueJobId,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});
