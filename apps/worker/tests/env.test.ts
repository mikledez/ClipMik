import { describe, expect, it } from 'vitest';

import { normalizeDataPaths } from '../src/env';

const baseDir = '/repo';

describe('normalizeDataPaths', () => {
  it('anchors relative storage and temp paths at the base directory', () => {
    const normalized = normalizeDataPaths(
      { LOCAL_STORAGE_DIR: './.data/storage', TEMP_DIR: '.data/tmp' },
      baseDir,
    );

    expect(normalized.LOCAL_STORAGE_DIR).toBe('/repo/.data/storage');
    expect(normalized.TEMP_DIR).toBe('/repo/.data/tmp');
  });

  it('leaves absolute paths untouched', () => {
    const normalized = normalizeDataPaths(
      { LOCAL_STORAGE_DIR: '/var/clipmik/storage', TEMP_DIR: '/var/clipmik/tmp' },
      baseDir,
    );

    expect(normalized.LOCAL_STORAGE_DIR).toBe('/var/clipmik/storage');
    expect(normalized.TEMP_DIR).toBe('/var/clipmik/tmp');
  });

  it('does not invent values that are missing', () => {
    expect(normalizeDataPaths({}, baseDir)).toEqual({});
  });
});
