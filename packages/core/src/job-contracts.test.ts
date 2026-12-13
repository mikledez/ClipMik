import { describe, expect, it } from 'vitest';
import {
  MEDIA_JOB_KEEP_COMPLETED,
  MEDIA_JOB_KEEP_FAILED,
  PROBE_SOURCE_JOB,
  QUEUE_NAME,
  RENDER_CLIP_JOB,
  mediaJobOptions,
  probeJobId,
  probeSourceJobDataSchema,
  renderClipJobDataSchema,
  renderJobId,
} from './job-contracts';

describe('job contracts', () => {
  it('uses stable queue and job names', () => {
    expect(QUEUE_NAME).toBe('media');
    expect(PROBE_SOURCE_JOB).toBe('probe-source');
    expect(RENDER_CLIP_JOB).toBe('render-clip');
  });

  it('builds deterministic ids without colons', () => {
    expect(probeJobId('vs_123')).toBe('probe-vs_123');
    expect(renderJobId('clip_123')).toBe('render-clip_123');
    expect(probeJobId('vs_123')).not.toContain(':');
    expect(renderJobId('clip_123')).not.toContain(':');
  });

  it('rejects id segments that would break BullMQ ids', () => {
    expect(() => probeJobId('a:b')).toThrow();
    expect(() => renderJobId('a:b')).toThrow();
    expect(() => probeJobId('')).toThrow();
  });

  it('validates job payloads', () => {
    expect(probeSourceJobDataSchema.safeParse({ videoSourceId: 'vs_1' }).success).toBe(true);
    expect(renderClipJobDataSchema.safeParse({ clipId: 'clip_1' }).success).toBe(true);
    expect(probeSourceJobDataSchema.safeParse({ videoSourceId: '   ' }).success).toBe(false);
    expect(renderClipJobDataSchema.safeParse({}).success).toBe(false);
  });

  it('builds the shared media job options', () => {
    expect(mediaJobOptions({ jobAttempts: 5, jobBackoffMs: 1234 })).toEqual({
      attempts: 5,
      backoff: { type: 'exponential', delay: 1234 },
      removeOnComplete: { count: MEDIA_JOB_KEEP_COMPLETED },
      removeOnFail: { count: MEDIA_JOB_KEEP_FAILED },
    });
  });
});
