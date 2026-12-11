import { describe, expect, it } from 'vitest';
import { StorageError, ValidationError } from '../errors';
import {
  assertStorageKey,
  buildClipKey,
  buildSourceKey,
  sanitizeFilename,
} from './keys';

describe('sanitizeFilename', () => {
  it('keeps allowed characters and replaces the rest', () => {
    expect(sanitizeFilename('my video?.mp4')).toBe('my_video_.mp4');
    expect(sanitizeFilename('clip_01-final.MOV')).toBe('clip_01-final.MOV');
  });

  it('drops directory components and leading dots', () => {
    expect(sanitizeFilename('../evil.mp4')).toBe('evil.mp4');
    expect(sanitizeFilename('C:\\path\\vacation.MOV')).toBe('vacation.MOV');
    expect(sanitizeFilename('.hidden')).toBe('hidden');
    expect(sanitizeFilename('....')).toBe('video');
  });

  it('falls back for empty or unusable names', () => {
    expect(sanitizeFilename('')).toBe('video');
    expect(sanitizeFilename('   ')).toBe('video');
    expect(sanitizeFilename('...')).toBe('video');
    expect(sanitizeFilename('', 'upload')).toBe('upload');
  });

  it('caps the name at 120 characters', () => {
    expect(sanitizeFilename('a'.repeat(200))).toHaveLength(120);
  });

  it('strips trailing dots so generated keys stay valid', () => {
    expect(sanitizeFilename('clip.')).toBe('clip');
    expect(sanitizeFilename('clip...')).toBe('clip');
    expect(sanitizeFilename(`${'a'.repeat(119)}.${'b'.repeat(10)}`)).toBe('a'.repeat(119));
  });
});

describe('storage keys', () => {
  it('builds deterministic source and clip keys', () => {
    expect(buildSourceKey('vs_1', 'my clip.mov')).toBe('sources/vs_1/my_clip.mov');
    expect(buildSourceKey('vs_1', 'video.mp4')).toBe('sources/vs_1/video.mp4');
    expect(buildClipKey('clip_1')).toBe('clips/clip_1/vertical-9x16.mp4');
  });

  it('rejects unsafe ids', () => {
    expect(() => buildSourceKey('../vs', 'video.mp4')).toThrow(ValidationError);
    expect(() => buildSourceKey('VS_1', 'video.mp4')).toThrow(ValidationError);
    expect(() => buildClipKey('clip/1')).toThrow(ValidationError);
    expect(() => buildClipKey('Clip_1')).toThrow(ValidationError);
    expect(() => buildClipKey('')).toThrow(ValidationError);
  });

  it('accepts ordinary relative keys', () => {
    expect(assertStorageKey('sources/vs_1/video.mp4')).toBe('sources/vs_1/video.mp4');
    expect(assertStorageKey('clips/clip_1/vertical-9x16.mp4')).toBe(
      'clips/clip_1/vertical-9x16.mp4',
    );
  });

  it.each([
    '',
    '../escape.mp4',
    'a/../../escape.mp4',
    '/absolute/path.mp4',
    'C:/absolute.mp4',
    'a\\b.mp4',
    '.staging/file.part',
    '.staging',
    '.STAGING/file.part',
    '.Staging',
    './a.mp4',
    'a//b.mp4',
    'a/./b.mp4',
    'a./b.mp4',
    'a /b.mp4',
    'a\u0000b.mp4',
    'a\nb.mp4',
    'a\u007fb.mp4',
  ])('rejects unsafe key %j', (key) => {
    expect(() => assertStorageKey(key)).toThrow(StorageError);
  });
});
