import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import type { Job } from 'bullmq';
import {
  buildProbeArgs,
  parseProbeJson,
  probeSourceJobDataSchema,
  MediaError,
  ValidationError,
  type AppConfig,
  type Logger,
  type ProbeResult,
  type ProbeSourceJobData,
  type Storage,
} from '@clipmik/core';

import { toErrorMessage } from './error-message';
import type { RunProcess } from './process';
import type { WorkerRepository } from './repository';

export interface ProbeSourceDeps {
  repository: WorkerRepository;
  storage: Storage;
  config: AppConfig;
  logger: Logger;
  runProcess: RunProcess;
  tempDir: string;
}

export type ProbeSourceProcessor = (
  job: Job<ProbeSourceJobData>,
  signal?: AbortSignal,
) => Promise<void>;

/** Prisma `Int` is a signed 32-bit value. */
const MAX_PRISMA_INT = 2_147_483_647;
/** Frames larger than this are implausible and would not fit real displays. */
const MAX_DIMENSION = 100_000;

function assertProbeBounds(probe: ProbeResult): void {
  if (
    !Number.isInteger(probe.durationMs) ||
    probe.durationMs <= 0 ||
    probe.durationMs > MAX_PRISMA_INT
  ) {
    throw new MediaError(`Source duration ${probe.durationMs}ms is out of the supported range`);
  }
  for (const dimension of [probe.width, probe.height]) {
    if (!Number.isInteger(dimension) || dimension < 1 || dimension > MAX_DIMENSION) {
      throw new MediaError(`Source dimensions ${probe.width}x${probe.height} are out of range`);
    }
  }
}

/**
 * Download the source to a temp file, probe it, and persist the result.
 *
 * Retry policy is deliberately split: transient failures (storage, process)
 * are rethrown so BullMQ retries, but on the final attempt the source row is
 * marked FAILED and the error is swallowed so the job does not stay in the
 * failed queue. A row that has already left PROCESSING is never touched.
 */
export function createProbeSourceProcessor(deps: ProbeSourceDeps): ProbeSourceProcessor {
  const { repository, storage, config, logger, runProcess } = deps;

  return async (job, signal) => {
    const parsed = probeSourceJobDataSchema.safeParse(job.data);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'data'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid probe-source job data: ${details}`);
    }

    const sourceId = parsed.data.videoSourceId;
    const source = await repository.getSource(sourceId);
    if (source === null) {
      logger.warn('probe source no longer exists', { sourceId });
      return;
    }
    if (source.status !== 'PROCESSING') {
      logger.debug('probe source is not processing', { sourceId, status: source.status });
      return;
    }

    let tempPath: string | undefined;
    try {
      await fsp.mkdir(deps.tempDir, { recursive: true, mode: 0o700 });
      tempPath = join(deps.tempDir, `probe-${randomUUID()}.media`);

      const object = await storage.get(source.storageKey);
      await pipeline(
        object.stream,
        createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }),
        { signal },
      );

      const result = await runProcess({
        command: config.ffprobePath,
        args: buildProbeArgs(tempPath),
        signal,
      });
      const probe = parseProbeJson(result.stdout);
      assertProbeBounds(probe);

      const updated = await repository.markSourceReady(sourceId, {
        durationMs: probe.durationMs,
        width: probe.width,
        height: probe.height,
      });
      if (updated === 0) {
        logger.debug('source changed state before probe result was saved', { sourceId });
        return;
      }

      logger.info('source probe completed', {
        sourceId,
        durationMs: probe.durationMs,
        width: probe.width,
        height: probe.height,
      });
    } catch (error) {
      const attempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 1;
      const isFinalAttempt = attempt >= maxAttempts;
      const message = toErrorMessage(error);

      logger.warn('source probe failed', {
        sourceId,
        attempt,
        maxAttempts,
        final: isFinalAttempt,
        error: message,
      });

      // Shutdown aborts in-flight work; leave the row PROCESSING so BullMQ can
      // retry it after restart instead of writing a premature FAILED status.
      if (signal?.aborted) {
        logger.debug('source probe aborted; leaving source PROCESSING for retry', { sourceId });
        throw error;
      }

      if (isFinalAttempt) {
        const updated = await repository.markSourceFailed(sourceId, message);
        if (updated === 0) {
          logger.debug('source was already terminal when the probe failed', { sourceId });
        }
        return;
      }
      throw error;
    } finally {
      if (tempPath !== undefined) {
        await fsp.unlink(tempPath).catch(() => undefined);
      }
    }
  };
}
