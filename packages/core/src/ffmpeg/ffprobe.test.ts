import { describe, expect, it } from 'vitest';
import { MediaError } from '../errors';
import { buildClipArgs } from './args';
import { buildProbeArgs, parseProbeJson } from './ffprobe';

const valid = {
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, duration: '10.5' },
    { index: 1, codec_type: 'audio', codec_name: 'aac' },
  ],
  format: { duration: '10.5' },
};

describe('buildProbeArgs', () => {
  it('asks for JSON format and stream info', () => {
    expect(buildProbeArgs('/data/source.mp4')).toEqual([
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '/data/source.mp4',
    ]);
    expect(() => buildProbeArgs('')).toThrow(MediaError);
    expect(() => buildProbeArgs('-input.mp4')).toThrow(MediaError);
  });
});

describe('parseProbeJson', () => {
  it('extracts duration, dimensions, stream index, and stream presence', () => {
    expect(parseProbeJson(valid)).toEqual({
      durationMs: 10_500,
      width: 1080,
      height: 1920,
      hasVideo: true,
      videoCodec: 'h264',
      videoStreamIndex: 0,
      hasAudio: true,
      audioCodec: 'aac',
    });
  });

  it('accepts a JSON string', () => {
    expect(parseProbeJson(JSON.stringify(valid)).durationMs).toBe(10_500);
  });

  it('falls back to the video stream duration', () => {
    const parsed = parseProbeJson({ ...valid, format: {} });
    expect(parsed.durationMs).toBe(10_500);
  });

  it('falls back to the stream duration when format duration is zero', () => {
    const parsed = parseProbeJson({ ...valid, format: { duration: '0' } });
    expect(parsed.durationMs).toBe(10_500);
  });

  it('falls back to the stream duration when format duration is sub-millisecond', () => {
    const parsed = parseProbeJson({ ...valid, format: { duration: '0.0004' } });
    expect(parsed.durationMs).toBe(10_500);
  });

  it('skips attached cover art and returns the real video stream index', () => {
    const parsed = parseProbeJson({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'mjpeg',
          width: 600,
          height: 600,
          disposition: { attached_pic: 1 },
        },
        {
          index: 1,
          codec_type: 'video',
          codec_name: 'h264',
          width: 1920,
          height: 1080,
          duration: '20.5',
        },
      ],
      format: { duration: '20.5' },
    });

    expect(parsed.width).toBe(1920);
    expect(parsed.height).toBe(1080);
    expect(parsed.videoCodec).toBe('h264');
    expect(parsed.videoStreamIndex).toBe(1);

    const args = buildClipArgs({
      inputPath: '/data/source.mp4',
      outputPath: '/data/clip.mp4',
      startMs: 0,
      endMs: 20_000,
      presetId: 'vertical-9x16',
      videoStreamIndex: parsed.videoStreamIndex,
    });
    expect(args[args.indexOf('-map') + 1]).toBe('0:1');
  });

  it('prefers the default real video stream over an earlier non-default stream', () => {
    const parsed = parseProbeJson({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'h264',
          width: 640,
          height: 360,
          duration: '10',
          disposition: { default: 0 },
        },
        {
          index: 2,
          codec_type: 'video',
          codec_name: 'h264',
          width: 1920,
          height: 1080,
          duration: '10',
          disposition: { default: 1 },
        },
      ],
      format: { duration: '10' },
    });

    expect(parsed.videoStreamIndex).toBe(2);
    expect(parsed.width).toBe(1920);
  });

  it('accepts an MJPEG video stream', () => {
    const parsed = parseProbeJson({
      streams: [
        { index: 0, codec_type: 'video', codec_name: 'mjpeg', width: 1280, height: 720 },
      ],
      format: { duration: '10' },
    });
    expect(parsed.videoCodec).toBe('mjpeg');
    expect(parsed.videoStreamIndex).toBe(0);
  });

  it('rejects sources that only contain attached cover art', () => {
    expect(() =>
      parseProbeJson({
        streams: [
          {
            index: 0,
            codec_type: 'video',
            codec_name: 'mjpeg',
            width: 600,
            height: 600,
            disposition: { attached_pic: 1 },
          },
        ],
        format: { duration: '10' },
      }),
    ).toThrow(/No real video stream found/);
  });

  it('requires a valid absolute stream index on the selected video', () => {
    expect(() =>
      parseProbeJson({
        streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720 }],
        format: { duration: '10' },
      }),
    ).toThrow(/valid index/);
  });

  it('reports audio-less sources', () => {
    const parsed = parseProbeJson({ ...valid, streams: [valid.streams[0]] });
    expect(parsed.hasAudio).toBe(false);
    expect(parsed.audioCodec).toBeNull();
  });

  it('rejects missing or invalid video streams', () => {
    expect(() => parseProbeJson({ streams: [], format: { duration: '10' } })).toThrow(MediaError);
    expect(() =>
      parseProbeJson({
        streams: [{ index: 2, codec_type: 'video', codec_name: 'h264' }],
        format: { duration: '10' },
      }),
    ).toThrow(MediaError);
  });

  it('rejects missing or zero duration', () => {
    const noDuration = { index: 0, codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920 };
    expect(() => parseProbeJson({ streams: [noDuration], format: {} })).toThrow(MediaError);
    expect(() => parseProbeJson({ streams: [noDuration], format: { duration: '0' } })).toThrow(
      MediaError,
    );
  });

  it('rejects invalid JSON', () => {
    expect(() => parseProbeJson('{not json')).toThrow(MediaError);
    expect(() => parseProbeJson(null)).toThrow(MediaError);
  });
});
