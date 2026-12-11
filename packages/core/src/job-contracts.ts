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

export function renderJobId(clipId: string): string {
  assertJobIdPart(clipId);
  return clipId;
}
