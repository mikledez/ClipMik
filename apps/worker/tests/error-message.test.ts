import { describe, expect, it } from 'vitest';

import { toErrorMessage } from '../src/error-message';

describe('toErrorMessage', () => {
  it('collapses whitespace into a single line', () => {
    expect(toErrorMessage(new Error('line one\nline two\tend'))).toBe('line one line two end');
  });

  it('strips absolute temp and storage paths to their basename', () => {
    expect(toErrorMessage(new Error('/tmp/clipmik-abc/source.mp4 is missing'))).toBe(
      'source.mp4 is missing',
    );
    expect(toErrorMessage(new Error('C:\\tmp\\clipmik\\source.mp4 is missing'))).toBe(
      'source.mp4 is missing',
    );
  });

  it('strips storage key prefixes to their basename', () => {
    expect(toErrorMessage(new Error('failed to read sources/vs_1/video.mp4'))).toBe(
      'failed to read video.mp4',
    );
    expect(toErrorMessage(new Error('clips/clip_1/output.mp4 is unreadable'))).toBe(
      'output.mp4 is unreadable',
    );
  });

  it('keeps ordinary slashes and ratios intact', () => {
    expect(toErrorMessage(new Error('progress 3/4 at clip 1/2'))).toBe('progress 3/4 at clip 1/2');
  });

  it('never includes the stack', () => {
    const error = new Error('friendly message');
    error.stack = 'Error: friendly message\\n    at secret (/tmp/internal.ts:1:1)';
    expect(toErrorMessage(error)).toBe('friendly message');
  });

  it('caps the message at 500 characters', () => {
    expect(toErrorMessage(new Error('x'.repeat(800)))).toHaveLength(500);
  });

  it('falls back to a placeholder for an empty message', () => {
    expect(toErrorMessage(new Error('   '))).toBe('Unknown error');
  });
});
