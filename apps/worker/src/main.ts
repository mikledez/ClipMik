import { join } from 'node:path';

import type { Job } from 'bullmq';
import { Worker } from 'bullmq';

import {
  createLogger,
  createReadyStorage,
  getConfig,
} from '@clipmik/core';
import { createPrismaClient } from '@clipmik/db';

import { createAbortRegistry } from './abort-registry';
import { loadEnv } from './env';
import { toErrorMessage } from './error-message';
import { createMediaProcessor, runRequeueingOnAbort } from './processor';
import { createProbeSourceProcessor } from './probe-source';
import { runProcess } from './process';
import {
  createMediaQueue,
  createRedisOptions,
  WORKER_QUEUE_NAME,
  type MediaJobData,
} from './queue';
import { createReconciler } from './reconcile';
import { createRenderClipProcessor } from './render-clip';
import { createRepository } from './repository';
import { RENDER_STAGING_PATTERN, sweepTempDir } from './temp-sweep';
import { withTimeout } from './with-timeout';

const READY_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_MS = 20_000;

function jobLogFields(job: Job<MediaJobData>): Record<string, unknown> {
  return {
    jobId: job.id,
    jobName: job.name,
    ...('videoSourceId' in job.data ? { sourceId: job.data.videoSourceId } : {}),
    ...('clipId' in job.data ? { clipId: job.data.clipId } : {}),
  };
}

async function bootstrap(): Promise<void> {
  loadEnv();
  const config = getConfig();
  const logger = createLogger({ level: config.logLevel });

  try {
    const swept = await sweepTempDir(config.tempDir, config.stagingTtlMs);
    logger.info('temp sweep completed', { ...swept });
  } catch (error) {
    logger.warn('temp sweep failed', { error: toErrorMessage(error) });
  }

  const storage = await createReadyStorage(config, logger);

  // Remove render outputs a crashed worker left in storage staging. Uploads in
  // the same directory are left alone (different prefix).
  try {
    const swept = await sweepTempDir(
      join(config.localStorageDir, '.staging'),
      config.stagingTtlMs,
      Date.now(),
      RENDER_STAGING_PATTERN,
    );
    logger.info('render staging sweep completed', { ...swept });
  } catch (error) {
    logger.warn('render staging sweep failed', { error: toErrorMessage(error) });
  }
  const prisma = createPrismaClient({ databaseUrl: config.databaseUrl });
  const queue = createMediaQueue(config, logger);

  // Attach structured error listeners before any connection/readiness wait: an
  // ioredis 'error' event without a listener would otherwise be unhandled.
  queue.on('error', (error) => {
    logger.error('queue error', { error: toErrorMessage(error) });
  });

  const repository = createRepository(prisma);
  const abortRegistry = createAbortRegistry();
  const probeProcessor = createProbeSourceProcessor({
    repository,
    storage,
    config,
    logger,
    runProcess,
    tempDir: config.tempDir,
  });
  const renderProcessor = createRenderClipProcessor({
    repository,
    storage,
    config,
    logger,
    runProcess,
    tempDir: config.tempDir,
  });
  const processor = createMediaProcessor({ probe: probeProcessor, render: renderProcessor });

  // One Worker on the shared `media` queue dispatching by job name. A second
  // Worker on the same queue would race this one for both job types.
  const worker = new Worker<MediaJobData>(
    WORKER_QUEUE_NAME,
    async (job, token) => {
      const jobId = job.id ?? job.name;
      const signal = abortRegistry.register(jobId);
      try {
        await runRequeueingOnAbort(job, token, signal, () => processor(job, signal));
      } finally {
        abortRegistry.release(jobId);
      }
    },
    {
      connection: createRedisOptions(config),
      concurrency: config.workerConcurrency,
      lockDuration: config.jobLockDurationMs,
      autorun: true,
    },
  );

  worker.on('completed', (job) => {
    logger.info('media job completed', jobLogFields(job));
  });
  worker.on('failed', (job, error) => {
    logger.error('media job failed', {
      ...(job === undefined ? {} : jobLogFields(job)),
      error: toErrorMessage(error),
    });
  });
  worker.on('error', (error) => {
    logger.error('worker error', { error: toErrorMessage(error) });
  });

  // A Redis outage at bootstrap is fatal: without it no job can run and the
  // reconciler cannot tell live jobs from lost ones. Bound the wait so a black
  // hole cannot hang startup forever.
  try {
    await withTimeout(
      Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]),
      READY_TIMEOUT_MS,
      `Redis did not become ready within ${READY_TIMEOUT_MS}ms`,
    );
  } catch (error) {
    logger.error('worker readiness check failed', { error: toErrorMessage(error) });
    throw error;
  }

  const reconciler = createReconciler({ repository, queue, config, logger });
  const timer = setInterval(() => {
    void reconciler
      .reconcileOnce()
      .then((summary) => {
        if (summary.skipped) {
          return;
        }
        logger.info('reconciliation completed', {
          checkedSources: summary.checkedSources,
          checkedClips: summary.checkedClips,
          failedSources: summary.failedSources,
          failedClips: summary.failedClips,
        });
      })
      .catch((error: unknown) => {
        logger.error('reconciliation crashed', { error: toErrorMessage(error) });
      });
  }, config.reconcileIntervalMs);
  timer.unref();

  void reconciler
    .reconcileOnce()
    .then((summary) => {
      logger.info('startup reconciliation completed', {
        skipped: summary.skipped,
        checkedSources: summary.checkedSources,
        checkedClips: summary.checkedClips,
        failedSources: summary.failedSources,
        failedClips: summary.failedClips,
      });
    })
    .catch((error: unknown) => {
      logger.error('startup reconciliation crashed', { error: toErrorMessage(error) });
    });

  logger.info('worker started', {
    nodeEnv: config.nodeEnv,
    queue: WORKER_QUEUE_NAME,
    concurrency: config.workerConcurrency,
    storageDir: config.localStorageDir,
    tempDir: config.tempDir,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      // A second signal means shutdown is stuck; do not wait for the bounded
      // close timeouts again.
      logger.warn('forcing shutdown', { signal });
      process.exit(1);
    }
    shuttingDown = true;
    logger.info('worker shutting down', { signal });

    clearInterval(timer);
    abortRegistry.abortAll(new Error('Worker is shutting down'));

    try {
      await withTimeout(worker.close(), CLOSE_TIMEOUT_MS, 'Timed out closing worker');
    } catch (error) {
      logger.error('failed to close worker', { error: toErrorMessage(error) });
      process.exit(1);
    }
    try {
      await withTimeout(queue.close(), CLOSE_TIMEOUT_MS, 'Timed out closing queue');
    } catch (error) {
      logger.error('failed to close queue', { error: toErrorMessage(error) });
      process.exit(1);
    }
    try {
      await prisma.$disconnect();
    } catch (error) {
      logger.error('failed to disconnect prisma', { error: toErrorMessage(error) });
      process.exit(1);
    }

    process.exitCode = 0;
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

async function main(): Promise<void> {
  await bootstrap();
}

main().catch((error: unknown) => {
  const message = toErrorMessage(error);
  try {
    createLogger().error('worker failed to start', { error: message });
  } catch {
    process.stderr.write(`worker failed to start: ${message}\n`);
  }
  process.exit(1);
});
