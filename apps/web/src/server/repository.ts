import type { PrismaClient } from '@clipmik/db';
import type { ClipStatus, VideoSourceStatus } from '@clipmik/core';

export interface SourceRow {
  id: string;
  title: string;
  originalFilename: string;
  storageKey: string;
  mimeType: string | null;
  sizeBytes: bigint;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  status: VideoSourceStatus;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClipRow {
  id: string;
  videoSourceId: string;
  title: string;
  startMs: number;
  endMs: number;
  preset: string;
  status: ClipStatus;
  progress: number;
  attempts: number;
  queueJobId: string | null;
  outputStorageKey: string | null;
  outputSizeBytes: bigint | null;
  outputDurationMs: number | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export interface CreateSourceData {
  id: string;
  title: string;
  originalFilename: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
}

export interface CreateClipData {
  id: string;
  videoSourceId: string;
  title: string;
  startMs: number;
  endMs: number;
  preset: string;
  queueJobId: string;
}

/** Database access used by the web API. */
export interface WebRepository {
  ping(): Promise<void>;
  listSources(limit: number): Promise<SourceRow[]>;
  getSource(id: string): Promise<SourceRow | null>;
  createSource(data: CreateSourceData): Promise<SourceRow>;
  /** PROCESSING → FAILED only; returns rows changed. */
  failProcessingSource(id: string, message: string): Promise<number>;
  listClips(filter: { videoSourceId?: string }, limit: number): Promise<ClipRow[]>;
  getClip(id: string): Promise<ClipRow | null>;
  createClip(data: CreateClipData): Promise<ClipRow>;
  /** QUEUED → FAILED only; returns rows changed. */
  failQueuedClip(id: string, message: string): Promise<number>;
}

export function createWebRepository(prisma: PrismaClient): WebRepository {
  return {
    async ping() {
      await prisma.$queryRaw`SELECT 1`;
    },
    listSources(limit) {
      return prisma.videoSource.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
    },
    getSource(id) {
      return prisma.videoSource.findUnique({ where: { id } });
    },
    createSource(data) {
      return prisma.videoSource.create({
        data: { ...data, sizeBytes: BigInt(data.sizeBytes), status: 'PROCESSING' },
      });
    },
    async failProcessingSource(id, message) {
      const result = await prisma.videoSource.updateMany({
        where: { id, status: 'PROCESSING' },
        data: { status: 'FAILED', error: message },
      });
      return result.count;
    },
    listClips(filter, limit) {
      return prisma.clip.findMany({
        where: filter.videoSourceId === undefined ? {} : { videoSourceId: filter.videoSourceId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
    },
    getClip(id) {
      return prisma.clip.findUnique({ where: { id } });
    },
    createClip(data) {
      return prisma.clip.create({ data: { ...data, status: 'QUEUED' } });
    },
    async failQueuedClip(id, message) {
      const result = await prisma.clip.updateMany({
        where: { id, status: 'QUEUED' },
        data: { status: 'FAILED', progress: 0, error: message, finishedAt: new Date() },
      });
      return result.count;
    },
  };
}
