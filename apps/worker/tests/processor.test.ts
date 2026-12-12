import { describe, expect, it, vi } from 'vitest';

import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { PROBE_SOURCE_JOB, RENDER_CLIP_JOB } from '@clipmik/core';

import {
  createMediaProcessor,
  runRequeueingOnAbort,
  SHUTDOWN_REQUEUE_DELAY_MS,
} from '../src/processor';
import type { MediaJobData } from '../src/queue';

function job(name: string, data: Record<string, unknown>): Job<MediaJobData> {
  return { id: 'job-1', name, data } as unknown as Job<MediaJobData>;
}

describe('createMediaProcessor', () => {
  it('routes probe-source jobs to the probe processor', async () => {
    const probe = vi.fn().mockResolvedValue(undefined);
    const processor = createMediaProcessor({ probe });
    const signal = new AbortController().signal;

    await processor(job(PROBE_SOURCE_JOB, { videoSourceId: 'vs_1' }), signal);

    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0]?.[1]).toBe(signal);
  });

  it('routes render-clip jobs to the render processor when provided', async () => {
    const render = vi.fn().mockResolvedValue(undefined);
    const processor = createMediaProcessor({ probe: vi.fn(), render });

    await processor(job(RENDER_CLIP_JOB, { clipId: 'clip_1' }));

    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]?.[0]?.data).toEqual({ clipId: 'clip_1' });
  });

  it('fails render-clip as unrecoverable when no render processor exists', async () => {
    const processor = createMediaProcessor({ probe: vi.fn() });

    await expect(processor(job(RENDER_CLIP_JOB, { clipId: 'clip_1' }))).rejects.toThrow(
      UnrecoverableError,
    );
  });

  it('rejects unknown job names as unrecoverable', async () => {
    const probe = vi.fn();
    const processor = createMediaProcessor({ probe });

    await expect(processor(job('definitely-not-a-job', {}))).rejects.toThrow(
      /Unknown job name/,
    );
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('runRequeueingOnAbort', () => {
  function requeueableJob(moveToDelayed = vi.fn().mockResolvedValue(undefined)) {
    return {
      job: { id: 'job-1', name: PROBE_SOURCE_JOB, data: {}, moveToDelayed } as unknown as Job<MediaJobData>,
      moveToDelayed,
    };
  }

  it('passes through success without touching the job', async () => {
    const { job: j, moveToDelayed } = requeueableJob();
    await runRequeueingOnAbort(j, 'tok', new AbortController().signal, async () => undefined);
    expect(moveToDelayed).not.toHaveBeenCalled();
  });

  it('rethrows ordinary failures so BullMQ counts the attempt', async () => {
    const { job: j, moveToDelayed } = requeueableJob();
    const failure = new Error('ffprobe exploded');
    await expect(
      runRequeueingOnAbort(j, 'tok', new AbortController().signal, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    expect(moveToDelayed).not.toHaveBeenCalled();
  });

  it('requeues an aborted job as delayed without consuming an attempt', async () => {
    const { job: j, moveToDelayed } = requeueableJob();
    const controller = new AbortController();
    controller.abort();

    await expect(
      runRequeueingOnAbort(
        j,
        'tok',
        controller.signal,
        () => Promise.reject(new Error('Command ffprobe was aborted')),
        () => 1_000,
      ),
    ).rejects.toThrow(DelayedError);
    expect(moveToDelayed).toHaveBeenCalledWith(1_000 + SHUTDOWN_REQUEUE_DELAY_MS, 'tok');
  });

  it('falls back to the original error when the job cannot be rescheduled', async () => {
    const { job: j } = requeueableJob(vi.fn().mockRejectedValue(new Error('redis gone')));
    const controller = new AbortController();
    controller.abort();
    const failure = new Error('aborted');

    await expect(
      runRequeueingOnAbort(j, 'tok', controller.signal, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
  });
});
