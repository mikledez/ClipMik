import { describe, expect, it } from 'vitest';
import { buildCreateClipSchema } from './clip-schema';

const config = { minClipDurationMs: 500, maxClipDurationSeconds: 3600 };

function schema() {
  return buildCreateClipSchema(config);
}

describe('buildCreateClipSchema', () => {
  it('parses a valid request and derives milliseconds', () => {
    const result = schema().safeParse({
      videoSourceId: 'vs_1',
      title: '  My clip  ',
      start: '00:10',
      end: '00:20',
      preset: 'vertical-9x16',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.title).toBe('My clip');
    expect(result.data.startMs).toBe(10_000);
    expect(result.data.endMs).toBe(20_000);
    expect(result.data.durationMs).toBe(10_000);
  });

  it('rejects end <= start at the end field', () => {
    const result = schema().safeParse({
      videoSourceId: 'vs_1',
      title: 'clip',
      start: '00:10',
      end: '00:10',
      preset: 'vertical-9x16',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.path.includes('end'))).toBe(true);
  });

  it('rejects negative timestamps at the start field', () => {
    const result = schema().safeParse({
      videoSourceId: 'vs_1',
      title: 'clip',
      start: '-1',
      end: '00:10',
      preset: 'vertical-9x16',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.path.includes('start'))).toBe(true);
  });

  it('rejects malformed timestamps', () => {
    const result = schema().safeParse({
      videoSourceId: 'vs_1',
      title: 'clip',
      start: 'abc',
      end: '00:10',
      preset: 'vertical-9x16',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.path.includes('start'))).toBe(true);
  });

  it('attaches a malformed end timestamp to the end field', () => {
    const result = schema().safeParse({
      videoSourceId: 'vs_1',
      title: 'clip',
      start: '00:10',
      end: 'not-a-time',
      preset: 'vertical-9x16',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.path.join('.') === 'end')).toBe(true);
  });

  it('enforces the minimum duration', () => {
    const result = schema().safeParse({
      videoSourceId: 'vs_1',
      title: 'clip',
      start: '0',
      end: '0.2',
      preset: 'vertical-9x16',
    });

    expect(result.success).toBe(false);
  });

  it('enforces the maximum duration', () => {
    const small = buildCreateClipSchema({ minClipDurationMs: 0, maxClipDurationSeconds: 2 });
    const result = small.safeParse({
      videoSourceId: 'vs_1',
      title: 'clip',
      start: '0',
      end: '3',
      preset: 'vertical-9x16',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.path.includes('end'))).toBe(true);
  });

  it('rejects empty ids, blank titles, and unknown presets', () => {
    const base = {
      videoSourceId: 'vs_1',
      title: 'clip',
      start: '0',
      end: '10',
      preset: 'vertical-9x16',
    };

    expect(schema().safeParse({ ...base, videoSourceId: '   ' }).success).toBe(false);
    expect(schema().safeParse({ ...base, title: '   ' }).success).toBe(false);
    expect(schema().safeParse({ ...base, preset: 'horizontal' }).success).toBe(false);
    expect(schema().safeParse({ ...base, title: 'x'.repeat(121) }).success).toBe(false);
  });
});
