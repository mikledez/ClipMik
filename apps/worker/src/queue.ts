import type { ConnectionOptions, Job } from 'bullmq';
import { Queue } from 'bullmq';

import {
  PROBE_SOURCE_JOB,
  QUEUE_NAME,
  RENDER_CLIP_JOB,
  mediaJobOptions,
  probeJobId,
  renderJobId,
  type AppConfig,
  type Logger,
  type ProbeSourceJobData,
  type RenderClipJobData,
} from '@clipmik/core';

export type MediaJobData = ProbeSourceJobData | RenderClipJobData;
export type MediaQueue = Queue<MediaJobData>;

/**
 * The single queue every media worker subscribes to. Slice 2's render jobs
 * share this queue, so job names must be dispatched inside one Worker.
 */
export const WORKER_QUEUE_NAME = QUEUE_NAME;

/**
 * BullMQ connection options. Returning options (rather than an IORedis
 * instance) lets BullMQ own, retry, and close its clients; the process is not
 * kept alive by a caller-owned socket.
 */
export function createRedisOptions(config: Pick<AppConfig, 'redisUrl'>): ConnectionOptions {
  return {
    url: config.redisUrl,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

/**
 * Build the media queue. Retry/retention defaults live on the queue so every
 * enqueue path (worker now, web later) gets the same policy without repeating
 * it at each call site.
 */
export function createMediaQueue(
  config: Pick<AppConfig, 'redisUrl' | 'jobAttempts' | 'jobBackoffMs'>,
  logger?: Logger,
): MediaQueue {
  const queue = new Queue<MediaJobData>(WORKER_QUEUE_NAME, {
    connection: createRedisOptions(config),
    defaultJobOptions: mediaJobOptions(config),
  });

  logger?.debug('media queue created', { queue: WORKER_QUEUE_NAME });
  return queue;
}

export async function waitUntilReady(queue: MediaQueue): Promise<void> {
  await queue.waitUntilReady();
}

export async function enqueueProbe(
  queue: MediaQueue,
  sourceId: string,
  config: Pick<AppConfig, 'jobAttempts' | 'jobBackoffMs'>,
): Promise<Job<MediaJobData, unknown, string>> {
  // Pass the policy explicitly in addition to the queue defaults so a queue
  // built elsewhere cannot silently change retry/retention behaviour.
  return queue.add(
    PROBE_SOURCE_JOB,
    { videoSourceId: sourceId },
    { ...mediaJobOptions(config), jobId: probeJobId(sourceId) },
  );
}

export async function enqueueRender(
  queue: MediaQueue,
  clipId: string,
  config: Pick<AppConfig, 'jobAttempts' | 'jobBackoffMs'>,
): Promise<Job<MediaJobData, unknown, string>> {
  return queue.add(
    RENDER_CLIP_JOB,
    { clipId },
    { ...mediaJobOptions(config), jobId: renderJobId(clipId) },
  );
}
