import { describe, expect, it } from 'vitest';
import { LOCAL_ONLY_STORAGE_MESSAGE, getConfig, parseConfig, resetConfigCache } from './config';
import { ValidationError } from './errors';

describe('parseConfig', () => {
  it('provides documented local-development defaults', () => {
    const config = parseConfig({});
    expect(config.nodeEnv).toBe('development');
    expect(config.port).toBe(3000);
    expect(config.databaseUrl).toContain('postgresql://');
    expect(config.redisUrl).toBe('redis://localhost:6379');
    expect(config.storageDriver).toBe('local');
    expect(config.localStorageDir).toBe('./.data/storage');
    expect(config.tempDir).toBe('./.data/tmp');
    expect(config.importDirs).toEqual(['./.data/imports']);
    expect(config.maxClipDurationSeconds).toBe(3600);
    expect(config.minClipDurationMs).toBe(500);
    expect(config.outputDurationToleranceMs).toBe(350);
    expect(config.ffmpegPath).toBe('ffmpeg');
    expect(config.ffprobePath).toBe('ffprobe');
    expect(config.workerConcurrency).toBe(1);
    expect(config.logLevel).toBe('info');
  });

  it('derives millisecond limits', () => {
    const config = parseConfig({
      MAX_CLIP_DURATION_SECONDS: '90',
    });
    expect(config.maxClipDurationMs).toBe(90_000);
  });

  it('parses comma-separated import directories', () => {
    const config = parseConfig({
      IMPORT_DIRS: ' ./one , ./two ,, ',
    });
    expect(config.importDirs).toEqual(['./one', './two']);
  });

  it('rejects IMPORT_DIRS with no usable entries', () => {
    expect(() => parseConfig({ IMPORT_DIRS: ' , , ' })).toThrow(ValidationError);
  });

  it('accepts only the local storage driver', () => {
    expect(parseConfig({ STORAGE_DRIVER: 'local' }).storageDriver).toBe('local');
    expect(() => parseConfig({ STORAGE_DRIVER: 's3' })).toThrow(
      /not implemented in M1; only local storage is supported/,
    );
    expect(() => parseConfig({ STORAGE_DRIVER: 'minio' })).toThrow(
      LOCAL_ONLY_STORAGE_MESSAGE('minio'),
    );
  });

  it('rejects invalid numbers and values as ValidationError', () => {
    expect(() => parseConfig({ WORKER_CONCURRENCY: 'abc' })).toThrow(ValidationError);
    expect(() => parseConfig({ PORT: '0' })).toThrow(ValidationError);
    expect(() => parseConfig({ MAX_CLIP_DURATION_SECONDS: '-1' })).toThrow(ValidationError);
    expect(() => parseConfig({ LOG_LEVEL: 'verbose' })).toThrow(ValidationError);
    expect(() => parseConfig({ NODE_ENV: 'staging' })).toThrow(ValidationError);
    expect(() => parseConfig({ STORAGE_DRIVER: '' })).toThrow(ValidationError);
  });

  it('coerces numeric strings', () => {
    const config = parseConfig({ PORT: '4000', WORKER_CONCURRENCY: '2' });
    expect(config.port).toBe(4000);
    expect(config.workerConcurrency).toBe(2);
  });

  it('lazily caches configuration and can be reset for tests', () => {
    const originalPort = process.env.PORT;
    try {
      resetConfigCache();
      process.env.PORT = '4321';
      const first = getConfig();
      expect(first.port).toBe(4321);

      process.env.PORT = '5000';
      expect(getConfig()).toBe(first);
      expect(getConfig().port).toBe(4321);

      resetConfigCache();
      expect(getConfig().port).toBe(5000);
    } finally {
      if (originalPort === undefined) {
        delete process.env.PORT;
      } else {
        process.env.PORT = originalPort;
      }
      resetConfigCache();
    }
  });

  it('uses a 24h staging TTL and typed local-only errors', () => {
    expect(parseConfig({}).stagingTtlMs).toBe(86_400_000);
    try {
      parseConfig({ STORAGE_DRIVER: 's3' });
      throw new Error('expected parseConfig to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).message).toContain(LOCAL_ONLY_STORAGE_MESSAGE('s3'));
    }
  });
});
