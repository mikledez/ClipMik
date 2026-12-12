import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createPrismaClient, type PrismaClient } from '@clipmik/db';

import { createRepository, type WorkerRepository } from '../src/repository';

const connectionString = process.env.TEST_DATABASE_URL;

if (!connectionString) {
  throw new Error('TEST_DATABASE_URL is required for database tests (`pnpm test:db`).');
}

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface SourceOverrides {
  status?: 'PROCESSING' | 'READY' | 'FAILED';
  updatedAt?: Date;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  error?: string | null;
}

interface ClipOverrides {
  status?: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  queueJobId?: string | null;
  updatedAt?: Date;
}

describe('worker repository', () => {
  let prisma: PrismaClient;
  let repository: WorkerRepository;
  const sourceIds: string[] = [];

  beforeAll(() => {
    prisma = createPrismaClient({ databaseUrl: connectionString });
    repository = createRepository(prisma);
  });

  afterEach(async () => {
    if (sourceIds.length > 0) {
      await prisma.clip.deleteMany({ where: { videoSourceId: { in: sourceIds } } });
      await prisma.videoSource.deleteMany({ where: { id: { in: sourceIds } } });
      sourceIds.length = 0;
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function createSource(overrides: SourceOverrides = {}) {
    const suffix = uniqueSuffix();
    const source = await prisma.videoSource.create({
      data: {
        title: `repo test source ${suffix}`,
        originalFilename: `repo-test-${suffix}.mp4`,
        storageKey: `repo-tests/${suffix}/source.mp4`,
        sizeBytes: 1_024n,
        ...overrides,
      },
    });
    sourceIds.push(source.id);
    return source;
  }

  async function createClip(
    videoSourceId: string,
    overrides: ClipOverrides = {},
  ) {
    const suffix = uniqueSuffix();
    return prisma.clip.create({
      data: {
        videoSourceId,
        title: `repo test clip ${suffix}`,
        startMs: 0,
        endMs: 1_000,
        queueJobId: `job-${suffix}`,
        ...overrides,
      },
    });
  }

  it('markSourceReady no-ops when the source is already READY', async () => {
    const source = await createSource({
      status: 'READY',
      durationMs: 5_000,
      width: 1_280,
      height: 720,
    });

    const updated = await repository.markSourceReady(source.id, {
      durationMs: 9_000,
      width: 1,
      height: 2,
    });

    expect(updated).toBe(0);
    const reloaded = await prisma.videoSource.findUnique({ where: { id: source.id } });
    expect(reloaded?.status).toBe('READY');
    expect(reloaded?.durationMs).toBe(5_000);
    expect(reloaded?.width).toBe(1_280);
    expect(reloaded?.height).toBe(720);
  });

  it('markSourceFailed does not overwrite a READY source', async () => {
    const source = await createSource({ status: 'READY' });

    const updated = await repository.markSourceFailed(source.id, 'probe failed');

    expect(updated).toBe(0);
    const reloaded = await prisma.videoSource.findUnique({ where: { id: source.id } });
    expect(reloaded?.status).toBe('READY');
    expect(reloaded?.error).toBeNull();
  });

  it('claimClip rejects a wrong job id and moves QUEUED to RUNNING once', async () => {
    const source = await createSource();
    const queueJobId = `claim-${uniqueSuffix()}`;
    const clip = await createClip(source.id, { status: 'QUEUED', queueJobId });

    await expect(repository.claimClip(clip.id, 'wrong-job-id')).resolves.toBe(false);
    let reloaded = await prisma.clip.findUnique({ where: { id: clip.id } });
    expect(reloaded?.status).toBe('QUEUED');
    expect(reloaded?.attempts).toBe(0);

    await expect(repository.claimClip(clip.id, queueJobId)).resolves.toBe(true);
    reloaded = await prisma.clip.findUnique({ where: { id: clip.id } });
    expect(reloaded?.status).toBe('RUNNING');
    expect(reloaded?.attempts).toBe(1);
    expect(reloaded?.startedAt).not.toBeNull();
  });

  it('completeClip only transitions from RUNNING', async () => {
    const source = await createSource();
    const output = {
      outputStorageKey: `clips/${uniqueSuffix()}/output.mp4`,
      outputSizeBytes: 10,
      outputDurationMs: 1_000,
    };

    const queued = await createClip(source.id, { status: 'QUEUED' });
    await expect(repository.completeClip(queued.id, output)).resolves.toBe(0);
    let reloaded = await prisma.clip.findUnique({ where: { id: queued.id } });
    expect(reloaded?.status).toBe('QUEUED');

    const running = await createClip(source.id, { status: 'RUNNING' });
    await expect(repository.completeClip(running.id, output)).resolves.toBe(1);
    reloaded = await prisma.clip.findUnique({ where: { id: running.id } });
    expect(reloaded?.status).toBe('COMPLETED');
    expect(reloaded?.progress).toBe(100);
    expect(reloaded?.outputSizeBytes).toBe(10n);
    expect(reloaded?.outputStorageKey).toBe(output.outputStorageKey);

    await expect(repository.completeClip(running.id, output)).resolves.toBe(0);
  });

  it('failClip only transitions QUEUED or RUNNING clips', async () => {
    const source = await createSource();

    const queued = await createClip(source.id, { status: 'QUEUED' });
    await expect(repository.failClip(queued.id, 'queued failure')).resolves.toBe(1);

    const running = await createClip(source.id, { status: 'RUNNING' });
    await expect(repository.failClip(running.id, 'running failure')).resolves.toBe(1);

    const completed = await createClip(source.id, { status: 'COMPLETED' });
    await expect(repository.failClip(completed.id, 'late failure')).resolves.toBe(0);

    const reloaded = await prisma.clip.findUnique({ where: { id: completed.id } });
    expect(reloaded?.status).toBe('COMPLETED');
    expect(reloaded?.error).toBeNull();
  });

  it('failStaleClip only fails a clip still in the status the reconciler read', async () => {
    const source = await createSource();

    const queued = await createClip(source.id, { status: 'QUEUED' });
    await expect(repository.failStaleClip(queued.id, 'QUEUED', 'lost job')).resolves.toBe(1);
    const failed = await prisma.clip.findUnique({ where: { id: queued.id } });
    expect(failed?.status).toBe('FAILED');
    expect(failed?.error).toBe('lost job');

    // Read as QUEUED, but a worker claimed it in between: must not be touched.
    const running = await createClip(source.id, { status: 'RUNNING' });
    await expect(repository.failStaleClip(running.id, 'QUEUED', 'lost job')).resolves.toBe(0);
    const untouched = await prisma.clip.findUnique({ where: { id: running.id } });
    expect(untouched?.status).toBe('RUNNING');
    expect(untouched?.error).toBeNull();
  });

  it('findStaleSources filters by status and cutoff', async () => {
    const now = Date.now();
    const old = new Date(now - 120_000);
    const cutoff = new Date(now - 60_000);

    const stale = await createSource({ status: 'PROCESSING', updatedAt: old });
    const fresh = await createSource({ status: 'PROCESSING' });
    const ready = await createSource({ status: 'READY', updatedAt: old });

    const rows = await repository.findStaleSources(cutoff, 100);
    const ids = rows.map((row) => row.id);

    expect(ids).toContain(stale.id);
    expect(ids).not.toContain(fresh.id);
    expect(ids).not.toContain(ready.id);
  });

  it('findStaleClips returns QUEUED and RUNNING clips past the cutoff', async () => {
    const now = Date.now();
    const old = new Date(now - 120_000);
    const cutoff = new Date(now - 60_000);
    const source = await createSource();

    const stale = await createClip(source.id, { status: 'QUEUED', updatedAt: old });
    const fresh = await createClip(source.id, { status: 'QUEUED' });
    const running = await createClip(source.id, { status: 'RUNNING', updatedAt: old });
    const completed = await createClip(source.id, {
      status: 'COMPLETED',
      updatedAt: old,
    });

    const rows = await repository.findStaleClips(cutoff, 100);
    const ids = rows.map((row) => row.id);

    expect(ids).toContain(stale.id);
    expect(ids).not.toContain(fresh.id);
    expect(ids).toContain(running.id);
    expect(ids).not.toContain(completed.id);
  });

  it('getRenderInput returns the clip with its source fields', async () => {
    const source = await createSource({
      status: 'READY',
      durationMs: 9_000,
      width: 1_920,
      height: 1_080,
    });
    const clip = await createClip(source.id, { status: 'QUEUED' });

    const input = await repository.getRenderInput(clip.id);

    expect(input).toEqual({
      id: clip.id,
      status: 'QUEUED',
      queueJobId: clip.queueJobId,
      startMs: 0,
      endMs: 1_000,
      preset: 'vertical-9x16',
      source: { status: 'READY', storageKey: source.storageKey, durationMs: 9_000 },
    });
    await expect(repository.getRenderInput('does-not-exist')).resolves.toBeNull();
  });
});
