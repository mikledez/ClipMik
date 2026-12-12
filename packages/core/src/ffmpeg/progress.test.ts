import { describe, expect, it } from 'vitest';

import { createFfmpegProgressParser, type FfmpegProgress } from './progress';

function collect(): { events: FfmpegProgress[]; feed: (chunk: string) => void } {
  const events: FfmpegProgress[] = [];
  return { events, feed: createFfmpegProgressParser((p) => events.push(p)) };
}

describe('createFfmpegProgressParser', () => {
  it('emits one event per block using out_time_us', () => {
    const { events, feed } = collect();
    feed('frame=10\nout_time_us=1500000\nprogress=continue\n');
    feed('out_time_us=3000000\nprogress=end\n');

    expect(events).toEqual([
      { outTimeMs: 1500, done: false },
      { outTimeMs: 3000, done: true },
    ]);
  });

  it('handles lines split across chunks and CRLF endings', () => {
    const { events, feed } = collect();
    feed('out_time_u');
    feed('s=2500');
    feed('000\r\nprogr');
    feed('ess=continue\r\n');

    expect(events).toEqual([{ outTimeMs: 2500, done: false }]);
  });

  it('treats out_time_ms as microseconds and falls back to out_time', () => {
    const { events, feed } = collect();
    feed('out_time_ms=750000\nprogress=continue\n');
    feed('out_time=00:01:02.500000\nprogress=continue\n');

    expect(events.map((e) => e.outTimeMs)).toEqual([750, 62_500]);
  });

  it('keeps the previous position when FFmpeg reports N/A', () => {
    const { events, feed } = collect();
    feed('out_time_us=N/A\nprogress=continue\n');
    feed('out_time_us=1000000\nprogress=continue\n');
    feed('out_time_us=N/A\nprogress=continue\n');

    expect(events.map((e) => e.outTimeMs)).toEqual([null, 1000, 1000]);
  });

  it('ignores malformed lines and does not emit without a progress line', () => {
    const { events, feed } = collect();
    feed('garbage\n=nokey\nout_time_us=-5\n');

    expect(events).toEqual([]);
  });
});
