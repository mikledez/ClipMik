import { describe, expect, it } from 'vitest';
import { buildClipArgs, formatSeconds } from './args';

describe('buildClipArgs', () => {
  const input = {
    inputPath: '/data/source.mp4',
    outputPath: '/data/clip.mp4',
    startMs: 1_000,
    endMs: 2_500,
    presetId: 'vertical-9x16',
  };

  it('seeks before the input and places the output last', () => {
    const args = buildClipArgs(input);
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
    expect(args.at(-1)).toBe('/data/clip.mp4');
  });

  it('uses fixed-point seconds for seek and duration', () => {
    const args = buildClipArgs(input);
    expect(args[args.indexOf('-ss') + 1]).toBe('1.000000');
    expect(args[args.indexOf('-t') + 1]).toBe('1.500000');
  });

  it('uses the cover-crop filter and never pads', () => {
    const args = buildClipArgs(input);
    const filter = args[args.indexOf('-vf') + 1] ?? '';
    expect(filter).toContain('force_original_aspect_ratio=increase');
    expect(filter).toContain('crop=1080:1920');
    expect(filter).not.toContain('pad=');
  });

  it('maps optional audio so silent sources render', () => {
    const args = buildClipArgs(input);
    expect(args[args.indexOf('-map') + 1]).toBe('0:v:0');
    expect(args).toContain('0:a?');
    expect(args).toContain('-c:a');
    expect(args).toContain('aac');
  });

  it('maps an explicit absolute video stream index', () => {
    const args = buildClipArgs({ ...input, videoStreamIndex: 1 });
    expect(args[args.indexOf('-map') + 1]).toBe('0:1');
    expect(args).toContain('0:a?');
  });

  it('rejects invalid video stream indexes', () => {
    expect(() => buildClipArgs({ ...input, videoStreamIndex: -1 })).toThrow();
    expect(() => buildClipArgs({ ...input, videoStreamIndex: 1.5 })).toThrow();
  });

  it('produces an argv array with no shell metacharacters', () => {
    const args = buildClipArgs({ ...input, inputPath: '/data/my source.mp4' });
    expect(Array.isArray(args)).toBe(true);
    for (const arg of args) {
      expect(typeof arg).toBe('string');
      expect(arg).not.toContain(';');
      expect(arg).not.toContain('&&');
    }
  });

  it('encodes the required codec settings', () => {
    const args = buildClipArgs(input);
    expect(args).toEqual(
      expect.arrayContaining([
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-progress',
        'pipe:1',
        '-nostats',
        '-f',
        'mp4',
        '-y',
      ]),
    );
  });

  it('rejects invalid ranges, unknown presets, and option-like paths', () => {
    expect(() => buildClipArgs({ ...input, endMs: 1_000 })).toThrow();
    expect(() => buildClipArgs({ ...input, startMs: -1 })).toThrow();
    expect(() => buildClipArgs({ ...input, presetId: 'square' })).toThrow();
    expect(() => buildClipArgs({ ...input, inputPath: '-input.mp4' })).toThrow();
    expect(() => buildClipArgs({ ...input, outputPath: '--output.mp4' })).toThrow();
  });
});

describe('duration helpers', () => {
  it('formats milliseconds as fixed-point seconds', () => {
    expect(formatSeconds(1_234)).toBe('1.234000');
    expect(() => formatSeconds(-1)).toThrow();
  });
});
