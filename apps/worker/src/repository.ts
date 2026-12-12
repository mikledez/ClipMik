import type { PrismaClient } from '@clipmik/db';
import type { ClipStatus, VideoSourceStatus } from '@clipmik/core';

export interface MarkSourceReadyInput {
  durationMs: number;
  width: number;
  height: number;
}

export interface CompleteClipInput {
  outputStorageKey: string;
  outputSizeBytes: bigint | number;
  outputDurationMs: number;
}

/** Everything the render processor needs, read in one query. */
export interface RenderInput {
  id: string;
  status: ClipStatus;
  queueJobId: string | null;
  startMs: number;
  endMs: number;
  preset: string;
  source: {
    status: VideoSourceStatus;
    storageKey: string;
    durationMs: number | null;
  };
}

export interface StaleSourceRow {
  id: string;
  updatedAt: Date;
  status: VideoSourceStatus;
}

export interface StaleClipRow {
  id: string;
  queueJobId: string | null;
  updatedAt: Date;
  status: ClipStatus;
}

/**
 * Database operations used by the worker processors and reconciler.
 *
 * State transitions are expressed as `updateMany` calls so they are safe to
 * retry: a second call against an already-terminal row affects zero rows and
 * never resurrects or overwrites a terminal status.
 */
export interface WorkerRepository {
  getSource(id: string): Promise<{
    id: string;
    storageKey: string;
    status: VideoSourceStatus;
  } | null>;

  markSourceReady(id: string, input: MarkSourceReadyInput): Promise<number>;
  markSourceFailed(id: string, message: string): Promise<number>;

  getClip(id: string): Promise<{
    id: string;
    status: ClipStatus;
    queueJobId: string | null;
    videoSourceId: string;
  } | null>;

  getRenderInput(id: string): Promise<RenderInput | null>;

  claimClip(id: string, jobId: string): Promise<boolean>;
  updateClipProgress(id: string, progress: number): Promise<number>;
  completeClip(id: string, input: CompleteClipInput): Promise<number>;
  failClip(id: string, message: string): Promise<number>;

  /**
   * Reconcile-only transition: fail a clip only if it is still in the exact
   * status observed by the reconciler, so a concurrent worker cannot be
   * clobbered.
   */
  failStaleClip(
    id: string,
    fromStatus: 'QUEUED' | 'RUNNING',
    message: string,
  ): Promise<number>;

  findStaleSources(cutoff: Date, limit: number): Promise<StaleSourceRow[]>;
  findStaleClips(cutoff: Date, limit: number): Promise<StaleClipRow[]>;
}

export function createRepository(prisma: PrismaClient): WorkerRepository {
  return {
    async getSource(id) {
      return prisma.videoSource.findUnique({
        where: { id },
        select: { id: true, storageKey: true, status: true },
      });
    },

    async markSourceReady(id, input) {
      const result = await prisma.videoSource.updateMany({
        where: { id, status: 'PROCESSING' },
        data: {
          status: 'READY',
          durationMs: input.durationMs,
          width: input.width,
          height: input.height,
          error: null,
        },
      });
      return result.count;
    },

    async markSourceFailed(id, message) {
      const result = await prisma.videoSource.updateMany({
        where: { id, status: 'PROCESSING' },
        data: { status: 'FAILED', error: message },
      });
      return result.count;
    },

    async getClip(id) {
      return prisma.clip.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          queueJobId: true,
          videoSourceId: true,
        },
      });
    },

    async getRenderInput(id) {
      const clip = await prisma.clip.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          queueJobId: true,
          startMs: true,
          endMs: true,
          preset: true,
          videoSource: {
            select: { status: true, storageKey: true, durationMs: true },
          },
        },
      });
      if (clip === null) {
        return null;
      }
      const { videoSource, ...rest } = clip;
      return { ...rest, source: videoSource };
    },

    async claimClip(id, jobId) {
      // `startedAt` is only a display marker, so a small non-atomic read is
      // acceptable: the state transition itself is guarded by updateMany.
      const current = await prisma.clip.findUnique({
        where: { id },
        select: { startedAt: true },
      });
      if (current === null) {
        return false;
      }

      const result = await prisma.clip.updateMany({
        where: {
          id,
          queueJobId: jobId,
          status: { in: ['QUEUED', 'RUNNING'] },
        },
        data: {
          status: 'RUNNING',
          attempts: { increment: 1 },
          ...(current.startedAt === null ? { startedAt: new Date() } : {}),
        },
      });
      return result.count > 0;
    },

    async updateClipProgress(id, progress) {
      const bounded = Number.isFinite(progress)
        ? Math.min(100, Math.max(0, Math.round(progress)))
        : 0;
      const result = await prisma.clip.updateMany({
        where: { id, status: 'RUNNING' },
        data: { progress: bounded },
      });
      return result.count;
    },

    async completeClip(id, input) {
      const result = await prisma.clip.updateMany({
        where: { id, status: 'RUNNING' },
        data: {
          status: 'COMPLETED',
          progress: 100,
          outputStorageKey: input.outputStorageKey,
          outputSizeBytes: BigInt(input.outputSizeBytes),
          outputDurationMs: input.outputDurationMs,
          finishedAt: new Date(),
          error: null,
        },
      });
      return result.count;
    },

    async failClip(id, message) {
      const result = await prisma.clip.updateMany({
        where: { id, status: { in: ['QUEUED', 'RUNNING'] } },
        data: {
          status: 'FAILED',
          progress: 0,
          error: message,
          finishedAt: new Date(),
        },
      });
      return result.count;
    },

    async failStaleClip(id, fromStatus, message) {
      const result = await prisma.clip.updateMany({
        where: { id, status: fromStatus },
        data: {
          status: 'FAILED',
          progress: 0,
          error: message,
          finishedAt: new Date(),
        },
      });
      return result.count;
    },

    async findStaleSources(cutoff, limit) {
      return prisma.videoSource.findMany({
        where: { status: 'PROCESSING', updatedAt: { lt: cutoff } },
        orderBy: { updatedAt: 'asc' },
        take: limit,
        select: { id: true, updatedAt: true, status: true },
      });
    },

    async findStaleClips(cutoff, limit) {
      // RUNNING is included: the reconciler decides by queue job state, so a
      // long render whose job is still active is left alone.
      return prisma.clip.findMany({
        where: { status: { in: ['QUEUED', 'RUNNING'] }, updatedAt: { lt: cutoff } },
        orderBy: { updatedAt: 'asc' },
        take: limit,
        select: { id: true, queueJobId: true, updatedAt: true, status: true },
      });
    },
  };
}
