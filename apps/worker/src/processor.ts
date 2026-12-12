import { DelayedError, UnrecoverableError, type Job } from 'bullmq';

import {
  PROBE_SOURCE_JOB,
  RENDER_CLIP_JOB,
  type ProbeSourceJobData,
  type RenderClipJobData,
} from '@clipmik/core';

import type { MediaJobData } from './queue';

export interface MediaProcessorDeps {
  probe: (job: Job<ProbeSourceJobData>, signal?: AbortSignal) => Promise<void>;
  render?: (job: Job<RenderClipJobData>, signal?: AbortSignal) => Promise<void>;
}

export type MediaJobProcessor = (
  job: Job<MediaJobData>,
  signal?: AbortSignal,
) => Promise<void>;

/**
 * Dispatch a job on the shared `media` queue by job name.
 *
 * Slice 1 only implements `probe-source`; `render-clip` is reserved for slice 2
 * and fails as unrecoverable instead of being retried against a missing
 * implementation. Unknown names are also unrecoverable.
 */
export function createMediaProcessor(deps: MediaProcessorDeps): MediaJobProcessor {
  const { probe, render } = deps;

  return async (job, signal) => {
    switch (job.name) {
      case PROBE_SOURCE_JOB:
        await probe(job as unknown as Job<ProbeSourceJobData>, signal);
        return;
      case RENDER_CLIP_JOB:
        if (render === undefined) {
          throw new UnrecoverableError('render-clip is not implemented yet');
        }
        await render(job as unknown as Job<RenderClipJobData>, signal);
        return;
      default:
        throw new UnrecoverableError(`Unknown job name: ${job.name}`);
    }
  };
}

/** Delay before a job interrupted by shutdown becomes runnable again. */
export const SHUTDOWN_REQUEUE_DELAY_MS = 5_000;

/**
 * Run a job, and if it failed because shutdown aborted it, put it back in the
 * delayed set instead of letting the failure count as an attempt.
 *
 * Without this, an abort on the final attempt moves the job to `failed`, and
 * the reconciler then marks the source FAILED even though nothing was wrong
 * with it. `moveToDelayed` + `DelayedError` is BullMQ's documented way to
 * reschedule from inside a processor without consuming an attempt.
 */
export async function runRequeueingOnAbort(
  job: Job<MediaJobData>,
  token: string | undefined,
  signal: AbortSignal,
  run: () => Promise<void>,
  now: () => number = Date.now,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (!signal.aborted) {
      throw error;
    }
    try {
      await job.moveToDelayed(now() + SHUTDOWN_REQUEUE_DELAY_MS, token);
    } catch {
      // Could not reschedule (e.g. Redis is gone); fall back to a normal failure.
      throw error;
    }
    throw new DelayedError();
  }
}
