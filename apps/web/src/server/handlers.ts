import { basename, extname } from 'node:path';

import {
  buildCreateClipSchema,
  buildSourceKey,
  detectVideoContainerFromPath,
  listImportCandidates,
  MediaError,
  renderJobId,
  resolveImportPath,
  ValidationError,
  type AppConfig,
  type Logger,
  type Storage,
} from '@clipmik/core';
import { z } from 'zod';

import type { ClipDto, ImportCandidateDto, SourceDto } from '../lib/api-types';
import { HttpError, issuesToFields } from './http';
import { serveFile } from './range';
import type { ClipRow, SourceRow, WebRepository } from './repository';

/** Producer side of the media queue, as the web app needs it. */
export interface WebQueue {
  enqueueProbe(sourceId: string): Promise<void>;
  enqueueRender(clipId: string): Promise<void>;
  ping(): Promise<void>;
}

export interface WebDeps {
  repository: WebRepository;
  storage: Storage;
  queue: WebQueue;
  config: Pick<
    AppConfig,
    'importDirs' | 'minClipDurationMs' | 'maxClipDurationSeconds'
  >;
  logger: Logger;
  newId: () => string;
}

const LIST_LIMIT = 200;
export const ENQUEUE_FAILED_MESSAGE = 'Could not queue the job; is Redis running?';

/** Containers that current Chrome/Firefox/Safari can usually play in <video>. */
const BROWSER_PLAYABLE_MIME = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
  'video/x-matroska',
]);

export function toSourceDto(row: SourceRow): SourceDto {
  return {
    id: row.id,
    title: row.title,
    originalFilename: row.originalFilename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes.toString(),
    durationMs: row.durationMs,
    width: row.width,
    height: row.height,
    status: row.status,
    error: row.error,
    browserPlayable: row.mimeType !== null && BROWSER_PLAYABLE_MIME.has(row.mimeType),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toClipDto(row: ClipRow): ClipDto {
  return {
    id: row.id,
    videoSourceId: row.videoSourceId,
    title: row.title,
    startMs: row.startMs,
    endMs: row.endMs,
    preset: row.preset,
    status: row.status,
    progress: row.progress,
    attempts: row.attempts,
    outputSizeBytes: row.outputSizeBytes === null ? null : row.outputSizeBytes.toString(),
    outputDurationMs: row.outputDurationMs,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function requireLocalStorage(storage: Storage): Required<Pick<Storage, 'localPath' | 'importFile'>> {
  if (storage.localPath === undefined || storage.importFile === undefined) {
    throw new HttpError(501, 'NOT_SUPPORTED', 'The storage driver does not support local files');
  }
  return {
    localPath: storage.localPath.bind(storage),
    importFile: storage.importFile.bind(storage),
  };
}

// ---------------------------------------------------------------- health

export async function getHealth(deps: WebDeps): Promise<{ status: number; body: unknown }> {
  const check = async (fn: () => Promise<void>): Promise<'ok' | 'error'> => {
    try {
      await fn();
      return 'ok';
    } catch (error) {
      deps.logger.warn('health check failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return 'error';
    }
  };
  const [db, redis] = await Promise.all([
    check(() => deps.repository.ping()),
    check(() => deps.queue.ping()),
  ]);
  const ok = db === 'ok' && redis === 'ok';
  return { status: ok ? 200 : 503, body: { status: ok ? 'ok' : 'degraded', db, redis } };
}

// ---------------------------------------------------------------- imports

export async function listImports(deps: WebDeps): Promise<{
  directories: string[];
  candidates: ImportCandidateDto[];
}> {
  const candidates = await listImportCandidates(deps.config.importDirs);
  return {
    directories: [...deps.config.importDirs],
    candidates: candidates.map((c) => ({
      path: c.path,
      name: c.name,
      sizeBytes: c.sizeBytes,
      modifiedAt: c.modifiedAt.toISOString(),
    })),
  };
}

const importRequestSchema = z.object({
  path: z.string().trim().min(1, 'path is required').max(4096, 'path is too long'),
  title: z.string().trim().max(120, 'title must be at most 120 characters').optional(),
});

/**
 * Register a recording that already exists on this machine. The path must lie
 * inside one of `IMPORT_DIRS` (checked after resolving symlinks) and its
 * content must be a supported container. The file is published into storage
 * by hard link or copy-on-write clone where the filesystem allows, so large
 * recordings are not duplicated.
 */
export async function importSource(deps: WebDeps, body: unknown): Promise<SourceDto> {
  const parsed = importRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid import request', issuesToFields(parsed.error.issues));
  }
  const local = requireLocalStorage(deps.storage);

  let resolved: { path: string; sizeBytes: number };
  try {
    resolved = await resolveImportPath(parsed.data.path, deps.config.importDirs);
  } catch (error) {
    if (error instanceof ValidationError) {
      throw new HttpError(400, 'INVALID_IMPORT_PATH', error.message, { path: error.message });
    }
    throw error;
  }

  let container;
  try {
    container = await detectVideoContainerFromPath(resolved.path);
  } catch (error) {
    if (error instanceof MediaError) {
      throw new HttpError(415, 'UNSUPPORTED_CONTAINER', error.message, { path: error.message });
    }
    throw error;
  }

  const filename = basename(resolved.path);
  const id = deps.newId();
  const key = buildSourceKey(id, filename);
  const title =
    parsed.data.title !== undefined && parsed.data.title.length > 0
      ? parsed.data.title
      : basename(filename, extname(filename)).slice(0, 120) || 'Recording';

  const { sizeBytes } = await local.importFile(resolved.path, key);

  let row: SourceRow;
  try {
    row = await deps.repository.createSource({
      id,
      title,
      originalFilename: filename,
      storageKey: key,
      mimeType: container.mime,
      sizeBytes,
    });
  } catch (error) {
    await deps.storage.delete(key).catch(() => undefined);
    throw error;
  }

  try {
    await deps.queue.enqueueProbe(id);
  } catch (error) {
    deps.logger.error('probe enqueue failed', {
      sourceId: id,
      error: error instanceof Error ? error.message : String(error),
    });
    await deps.repository.failProcessingSource(id, ENQUEUE_FAILED_MESSAGE).catch(() => 0);
    throw new HttpError(503, 'ENQUEUE_FAILED', ENQUEUE_FAILED_MESSAGE);
  }

  deps.logger.info('source imported', { sourceId: id, sizeBytes, mime: container.mime });
  return toSourceDto(row);
}

// ---------------------------------------------------------------- sources

export async function listSources(deps: WebDeps): Promise<SourceDto[]> {
  return (await deps.repository.listSources(LIST_LIMIT)).map(toSourceDto);
}

async function requireSource(deps: WebDeps, id: string): Promise<SourceRow> {
  const row = await deps.repository.getSource(id);
  if (row === null) {
    throw new HttpError(404, 'NOT_FOUND', 'Video source not found');
  }
  return row;
}

export async function getSource(deps: WebDeps, id: string): Promise<SourceDto> {
  return toSourceDto(await requireSource(deps, id));
}

export async function streamSource(
  deps: WebDeps,
  id: string,
  request: Request,
): Promise<Response> {
  const row = await requireSource(deps, id);
  const local = requireLocalStorage(deps.storage);
  const path = await local.localPath(row.storageKey).catch(() => {
    throw new HttpError(404, 'FILE_MISSING', 'Source file is missing from storage');
  });
  const stat = await deps.storage.stat(row.storageKey);
  if (stat === null) {
    throw new HttpError(404, 'FILE_MISSING', 'Source file is missing from storage');
  }
  return serveFile({
    path,
    sizeBytes: stat.sizeBytes,
    contentType: row.mimeType ?? 'application/octet-stream',
    rangeHeader: request.headers.get('range'),
    method: request.method,
  });
}

// ---------------------------------------------------------------- clips

export async function listClips(deps: WebDeps, url: URL): Promise<ClipDto[]> {
  const videoSourceId = url.searchParams.get('videoSourceId') ?? undefined;
  const rows = await deps.repository.listClips(
    videoSourceId === undefined ? {} : { videoSourceId },
    LIST_LIMIT,
  );
  return rows.map(toClipDto);
}

async function requireClip(deps: WebDeps, id: string): Promise<ClipRow> {
  const row = await deps.repository.getClip(id);
  if (row === null) {
    throw new HttpError(404, 'NOT_FOUND', 'Clip not found');
  }
  return row;
}

export async function getClip(deps: WebDeps, id: string): Promise<ClipDto> {
  return toClipDto(await requireClip(deps, id));
}

/**
 * Create a clip and queue its render. The row is written first (QUEUED, with
 * its deterministic job id) and then enqueued; if Redis rejects the job the
 * clip is marked FAILED so the UI never shows a clip that will not run. A
 * crash between the two steps is repaired by the worker's reconciler.
 */
export async function createClip(deps: WebDeps, body: unknown): Promise<ClipDto> {
  const schema = buildCreateClipSchema({
    minClipDurationMs: deps.config.minClipDurationMs,
    maxClipDurationSeconds: deps.config.maxClipDurationSeconds,
  });
  const withDefaults =
    typeof body === 'object' && body !== null && !('preset' in body)
      ? { ...body, preset: 'vertical-9x16' }
      : body;
  const parsed = schema.safeParse(withDefaults);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid clip request', issuesToFields(parsed.error.issues));
  }
  const input = parsed.data;

  const source = await deps.repository.getSource(input.videoSourceId);
  if (source === null) {
    throw new HttpError(404, 'NOT_FOUND', 'Video source not found', {
      videoSourceId: 'Video source not found',
    });
  }
  if (source.status !== 'READY' || source.durationMs === null) {
    throw new HttpError(409, 'SOURCE_NOT_READY', `Video source is ${source.status.toLowerCase()}`);
  }
  if (input.endMs > source.durationMs) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid clip request', {
      end: 'end is past the end of the video',
    });
  }

  const id = deps.newId();
  const row = await deps.repository.createClip({
    id,
    videoSourceId: source.id,
    title: input.title,
    startMs: input.startMs,
    endMs: input.endMs,
    preset: input.preset,
    queueJobId: renderJobId(id),
  });

  try {
    await deps.queue.enqueueRender(id);
  } catch (error) {
    deps.logger.error('render enqueue failed', {
      clipId: id,
      error: error instanceof Error ? error.message : String(error),
    });
    await deps.repository.failQueuedClip(id, ENQUEUE_FAILED_MESSAGE).catch(() => 0);
    throw new HttpError(503, 'CLIP_ENQUEUE_FAILED', ENQUEUE_FAILED_MESSAGE);
  }

  deps.logger.info('clip queued', { clipId: id, sourceId: source.id });
  return toClipDto(row);
}

export async function serveClip(
  deps: WebDeps,
  id: string,
  request: Request,
  disposition: 'inline' | 'attachment',
): Promise<Response> {
  const row = await requireClip(deps, id);
  if (row.status !== 'COMPLETED' || row.outputStorageKey === null) {
    throw new HttpError(409, 'CLIP_NOT_READY', `Clip is ${row.status.toLowerCase()}`);
  }
  const local = requireLocalStorage(deps.storage);
  const key = row.outputStorageKey;
  const path = await local.localPath(key).catch(() => {
    throw new HttpError(404, 'FILE_MISSING', 'Clip file is missing from storage');
  });
  const stat = await deps.storage.stat(key);
  if (stat === null) {
    throw new HttpError(404, 'FILE_MISSING', 'Clip file is missing from storage');
  }
  return serveFile({
    path,
    sizeBytes: stat.sizeBytes,
    contentType: 'video/mp4',
    rangeHeader: request.headers.get('range'),
    method: request.method,
    ...(disposition === 'attachment' ? { downloadName: clipDownloadName(row) } : {}),
  });
}

export function clipDownloadName(row: Pick<ClipRow, 'id' | 'title'>): string {
  const slug = row.title
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .toLowerCase();
  return `${slug || 'clip'}-${row.id.slice(0, 8)}.mp4`;
}
