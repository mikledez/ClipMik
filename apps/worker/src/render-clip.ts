import * as fsp from 'node:fs/promises';

import type { Job } from 'bullmq';
import {
  buildClipArgs,
  buildClipKey,
  buildProbeArgs,
  createFfmpegProgressParser,
  MediaError,
  parseProbeJson,
  renderClipJobDataSchema,
  ValidationError,
  type AppConfig,
  type Logger,
  type RenderClipJobData,
  type Storage,
} from '@clipmik/core';

import { toErrorMessage } from './error-message';
import type { RunProcess } from './process';
import type { WorkerRepository } from './repository';
import { downloadToTemp, removeQuietly } from './temp-file';

export interface RenderClipDeps {
  repository: WorkerRepository;
  storage: Storage;
  config: AppConfig;
  logger: Logger;
  runProcess: RunProcess;
  tempDir: string;
  /** Render timeout for a clip of the given length. Defaults to `defaultRenderTimeoutMs`. */
  renderTimeoutMs?: (clipDurationMs: number) => number;
  /** Clock for progress throttling; injectable for tests. */
  now?: () => number;
}

export type RenderClipProcessor = (
  job: Job<RenderClipJobData>,
  signal?: AbortSignal,
) => Promise<void>;

export const SOURCE_UNAVAILABLE_MESSAGE = 'Source video is not available; create a new clip';
export const RANGE_INVALID_MESSAGE = 'Clip range does not fit the source video';

/** Progress is written at most this often... */
export const PROGRESS_MIN_INTERVAL_MS = 2_000;
/** ...and only when it has risen by at least this many points. */
export const PROGRESS_MIN_STEP = 5;

/** FFmpeg stderr can be large on long renders; keep well above the default cap. */
const RENDER_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/** At least 5 minutes, or 20x the clip length for long clips. */
export function defaultRenderTimeoutMs(clipDurationMs: number): number {
  return Math.max(5 * 60_000, 20 * clipDurationMs);
}

/**
 * Render one clip: download the source, cut and reframe it with FFmpeg into a
 * staging file, verify the output with FFprobe, publish it atomically, and
 * mark the clip COMPLETED.
 *
 * Failure policy matches the probe processor: transient errors are rethrown
 * so BullMQ retries; on the final attempt the clip is marked FAILED and the
 * error is swallowed. A shutdown abort is rethrown so the job is requeued
 * (see `runRequeueingOnAbort`) and the clip is never marked FAILED for it.
 */
export function createRenderClipProcessor(deps: RenderClipDeps): RenderClipProcessor {
  const { repository, storage, config, logger, runProcess } = deps;
  const timeoutFor = deps.renderTimeoutMs ?? defaultRenderTimeoutMs;
  const now = deps.now ?? Date.now;

  return async (job, signal) => {
    const parsed = renderClipJobDataSchema.safeParse(job.data);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'data'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid render-clip job data: ${details}`);
    }

    const clipId = parsed.data.clipId;
    const clip = await repository.getRenderInput(clipId);
    if (clip === null) {
      logger.warn('render clip no longer exists', { clipId });
      return;
    }
    if (clip.status === 'COMPLETED' || clip.status === 'FAILED') {
      logger.debug('render clip is already terminal', { clipId, status: clip.status });
      return;
    }

    // Permanent problems with the request: fail once, never retry.
    if (clip.source.status === 'FAILED') {
      await failPermanently(clipId, SOURCE_UNAVAILABLE_MESSAGE);
      return;
    }
    const clipDurationMs = clip.endMs - clip.startMs;
    if (
      clip.source.status === 'READY' &&
      (clip.source.durationMs === null ||
        clip.startMs < 0 ||
        clip.endMs > clip.source.durationMs ||
        clipDurationMs < config.minClipDurationMs ||
        clipDurationMs > config.maxClipDurationMs)
    ) {
      await failPermanently(clipId, RANGE_INVALID_MESSAGE);
      return;
    }

    let tempPath: string | undefined;
    let stagingPath: string | undefined;
    let committed = false;
    const key = buildClipKey(clipId);
    // One deadline for all the work after the claim (download, render,
    // verify), so a stuck read or a hung ffprobe cannot hold the job forever.
    const timeoutMs = timeoutFor(clipDurationMs);
    let timeoutSignal: AbortSignal | undefined;

    try {
      if (clip.source.status !== 'READY') {
        // Still PROCESSING: retry later, the probe may finish.
        throw new MediaError('Source video is still being processed');
      }

      const jobId = job.id ?? '';
      const claimed = await repository.claimClip(clipId, jobId);
      if (!claimed) {
        logger.warn('render clip could not be claimed', { clipId, jobId });
        return;
      }

      timeoutSignal = AbortSignal.timeout(timeoutMs);
      const workSignal =
        signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal]);

      tempPath = await downloadToTemp(
        storage,
        clip.source.storageKey,
        deps.tempDir,
        'render',
        workSignal,
      );
      stagingPath = await storage.createStagingPath('render');

      const progress = createProgressWriter(clipId, clipDurationMs);
      try {
        await runProcess({
          command: config.ffmpegPath,
          args: buildClipArgs({
            inputPath: tempPath,
            outputPath: stagingPath,
            startMs: clip.startMs,
            endMs: clip.endMs,
            presetId: clip.preset,
          }),
          signal: workSignal,
          onStdout: progress.feed,
          maxBufferBytes: RENDER_MAX_BUFFER_BYTES,
        });
      } finally {
        await progress.settle();
      }

      const outputDurationMs = await verifyOutput(stagingPath, clipDurationMs, workSignal);

      const { sizeBytes } = await storage.commitFile(stagingPath, key);
      committed = true;

      const updated = await repository.completeClip(clipId, {
        outputStorageKey: key,
        outputSizeBytes: sizeBytes,
        outputDurationMs,
      });
      if (updated === 0) {
        // Not RUNNING any more. If a duplicate run (stalled job handed to a
        // second worker) already completed the clip, the file at `key` is its
        // live output and must stay. Otherwise the clip was failed or deleted
        // meanwhile and the output is an orphan.
        const current = await repository.getRenderInput(clipId);
        if (current?.status === 'COMPLETED') {
          logger.info('clip was completed by another run; keeping output', { clipId });
          return;
        }
        logger.warn('clip changed state during render; discarding output', { clipId });
        await deleteOutput(clipId, key);
        return;
      }

      logger.info('clip render completed', { clipId, sizeBytes, outputDurationMs });
    } catch (caught) {
      const error =
        timeoutSignal?.aborted === true && signal?.aborted !== true
          ? new MediaError(`Render timed out after ${Math.round(timeoutMs / 1000)}s`, {
              cause: caught,
            })
          : caught;
      const attempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 1;
      const isFinalAttempt = attempt >= maxAttempts;
      const message = toErrorMessage(error);

      logger.warn('clip render failed', {
        clipId,
        attempt,
        maxAttempts,
        final: isFinalAttempt,
        error: message,
      });

      if (signal?.aborted) {
        logger.debug('clip render aborted; leaving clip for retry', { clipId });
        throw error;
      }
      if (isFinalAttempt) {
        const updated = await repository.failClip(clipId, message);
        if (updated === 0) {
          logger.debug('clip was already terminal when the render failed', { clipId });
        } else if (committed) {
          // Published, but completing the row failed: the clip is FAILED now,
          // so its output would never be referenced.
          await deleteOutput(clipId, key);
        }
        return;
      }
      throw error;
    } finally {
      if (tempPath !== undefined) {
        await removeQuietly(tempPath);
      }
      if (stagingPath !== undefined && !committed) {
        await removeQuietly(stagingPath);
      }
    }
  };

  async function deleteOutput(clipId: string, key: string): Promise<void> {
    await storage.delete(key).catch((error: unknown) => {
      logger.error('failed to delete discarded clip output', {
        clipId,
        error: toErrorMessage(error),
      });
    });
  }

  async function failPermanently(clipId: string, message: string): Promise<void> {
    const updated = await repository.failClip(clipId, message);
    logger.warn('clip render rejected', { clipId, reason: message, updated });
  }

  async function verifyOutput(
    outputPath: string,
    expectedDurationMs: number,
    signal: AbortSignal | undefined,
  ): Promise<number> {
    const info = await fsp.stat(outputPath);
    if (info.size === 0) {
      throw new MediaError('Render produced an empty file');
    }
    const result = await runProcess({
      command: config.ffprobePath,
      args: buildProbeArgs(outputPath),
      signal,
    });
    const probe = parseProbeJson(result.stdout);
    const drift = Math.abs(probe.durationMs - expectedDurationMs);
    if (drift > config.outputDurationToleranceMs) {
      throw new MediaError(
        `Rendered duration ${probe.durationMs}ms differs from the requested ${expectedDurationMs}ms`,
      );
    }
    return probe.durationMs;
  }

  /**
   * Translate FFmpeg progress into throttled, non-overlapping DB writes.
   * Progress is capped at 99 here; `completeClip` sets 100.
   */
  function createProgressWriter(clipId: string, clipDurationMs: number) {
    let lastWritten = 0;
    let lastWriteAt = Number.NEGATIVE_INFINITY;
    // Writes are chained so they never overlap or land out of order; the
    // throttle above keeps the chain short.
    let chain: Promise<void> = Promise.resolve();

    const feed = createFfmpegProgressParser(({ outTimeMs }) => {
      if (outTimeMs === null) {
        return;
      }
      const percent = Math.min(99, Math.max(0, Math.floor((outTimeMs / clipDurationMs) * 100)));
      if (percent < lastWritten + PROGRESS_MIN_STEP) {
        return;
      }
      const at = now();
      if (at - lastWriteAt < PROGRESS_MIN_INTERVAL_MS) {
        return;
      }
      lastWritten = percent;
      lastWriteAt = at;
      chain = chain.then(async () => {
        try {
          await repository.updateClipProgress(clipId, percent);
        } catch (error) {
          logger.warn('failed to record clip progress', { clipId, error: toErrorMessage(error) });
        }
      });
    });

    return {
      feed,
      settle: () => chain,
    };
  }
}
