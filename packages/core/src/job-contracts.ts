import { z } from 'zod';
import { ValidationError } from './errors';

export const QUEUE_NAME = 'media';
export const PROBE_SOURCE_JOB = 'probe-source';
export const RENDER_CLIP_JOB = 'render-clip';

export const probeSourceJobDataSchema = z.object({
  videoSourceId: z.string().trim().min(1),
});
export type ProbeSourceJobData = z.infer<typeof probeSourceJobDataSchema>;

export const renderClipJobDataSchema = z.object({
  clipId: z.string().trim().min(1),
});
export type RenderClipJobData = z.infer<typeof renderClipJobDataSchema>;

/**
 * BullMQ job ids must not contain `:`. These helpers produce deterministic ids
 * (so a crashed job can be re-enqueued without duplicating work) and reject
 * inputs that would create an invalid id.
 */
function assertJobIdPart(value: string): void {
  if (value.length === 0) {
    throw new ValidationError('Job id segment must not be empty');
  }
  if (value.includes(':')) {
    throw new ValidationError(`Job id segment must not contain ":": "${value}"`);
  }
}

export function probeJobId(videoSourceId: string): string {
  assertJobIdPart(videoSourceId);
  return `probe-${videoSourceId}`;
}

/**
 * Deterministic render job id, mirroring `probe-<id>` so the two job families
 * are easy to tell apart in logs and BullMQ.
 */
export function renderJobId(clipId: string): string {
  assertJobIdPart(clipId);
  return `render-${clipId}`;
}

/** Completed jobs retained per queue; enough for reconcile/debug without unbounded growth. */
export const MEDIA_JOB_KEEP_COMPLETED = 1000;
/** Failed jobs retained per queue. */
export const MEDIA_JOB_KEEP_FAILED = 1000;

export interface MediaJobOptionsConfig {
  jobAttempts: number;
  jobBackoffMs: number;
}

export interface MediaJobOptions {
  attempts: number;
  backoff: { type: 'exponential'; delay: number };
  removeOnComplete: { count: number };
  removeOnFail: { count: number };
}

/**
 * Shared BullMQ job policy. The queue uses this as `defaultJobOptions`; enqueue
 * helpers also pass it explicitly so the policy travels with the job even if a
 * queue is constructed with different defaults (worker now, web later).
 */
export function mediaJobOptions(config: MediaJobOptionsConfig): MediaJobOptions {
  return {
    attempts: config.jobAttempts,
    backoff: { type: 'exponential', delay: config.jobBackoffMs },
    removeOnComplete: { count: MEDIA_JOB_KEEP_COMPLETED },
    removeOnFail: { count: MEDIA_JOB_KEEP_FAILED },
  };
}
