import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Job } from 'bullmq';
import {
  createLogger,
  parseConfig,
  ValidationError,
  type ProbeSourceJobData,
  type Storage,
} from '@clipmik/core';

import type { RunProcess } from '../src/process';
import { createProbeSourceProcessor } from '../src/probe-source';
import type { WorkerRepository } from '../src/repository';

const PROBE_JSON = JSON.stringify({
  streams: [
    {
      index: 0,
      codec_type: 'video',
      codec_name: 'h264',
      width: 1920,
      height: 1080,
    },
  ],
  format: { duration: '12.5' },
});

const logger = createLogger({ level: 'error', sink: () => undefined });
const config = parseConfig({});

function createFakeRepository() {
  return {
    getSource: vi.fn(),
    markSourceReady: vi.fn().mockResolvedValue(1),
    markSourceFailed: vi.fn().mockResolvedValue(1),
    getClip: vi.fn(),
    claimClip: vi.fn(),
    updateClipProgress: vi.fn(),
    completeClip: vi.fn(),
    failClip: vi.fn(),
    findStaleSources: vi.fn(),
    findStaleClips: vi.fn(),
  };
}

function asRepository(repository: ReturnType<typeof createFakeRepository>): WorkerRepository {
  return repository as unknown as WorkerRepository;
}

function createFakeStorage(): Storage {
  return {
    get: vi.fn(async () => ({
      stream: Readable.from([Buffer.from('fake media bytes')]),
      sizeBytes: 16,
    })),
  } as unknown as Storage;
}

function createJob(attemptsMade = 0, attempts = 3): Job<ProbeSourceJobData> {
  return {
    id: 'probe-vs_1',
    data: { videoSourceId: 'vs_1' },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<ProbeSourceJobData>;
}

describe('createProbeSourceProcessor', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'clipmik-probe-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('probes the source, marks it READY, and removes the temp file', async () => {
    const repository = createFakeRepository();
    repository.getSource.mockResolvedValue({
      id: 'vs_1',
      storageKey: 'sources/vs_1/video.mp4',
      status: 'PROCESSING',
    });
    const storage = createFakeStorage();
    const runProcess = vi.fn(async () => ({
      stdout: PROBE_JSON,
      stderr: '',
      exitCode: 0,
    })) as unknown as RunProcess;

    const processor = createProbeSourceProcessor({
      repository: asRepository(repository),
      storage,
      config,
      logger,
      runProcess,
      tempDir,
    });

    await processor(createJob());

    expect(storage.get).toHaveBeenCalledWith('sources/vs_1/video.mp4');
    expect(repository.markSourceReady).toHaveBeenCalledWith('vs_1', {
      durationMs: 12_500,
      width: 1920,
      height: 1080,
    });
    expect(repository.markSourceFailed).not.toHaveBeenCalled();
    expect(await readdir(tempDir)).toEqual([]);
  });

  it('probes a locally available source in place without copying or deleting it', async () => {
    const storageDir = await mkdtemp(join(tmpdir(), 'clipmik-probe-storage-'));
    try {
      const storedPath = join(storageDir, 'video.mp4');
      await writeFile(storedPath, 'stored bytes');

      const repository = createFakeRepository();
      repository.getSource.mockResolvedValue({
        id: 'vs_1',
        storageKey: 'sources/vs_1/video.mp4',
        status: 'PROCESSING',
      });
      const storage = {
        get: vi.fn(),
        localPath: vi.fn(async () => storedPath),
      } as unknown as Storage;
      const run = vi.fn(async () => ({
        stdout: PROBE_JSON,
        stderr: '',
        exitCode: 0,
      }));

      const processor = createProbeSourceProcessor({
        repository: asRepository(repository),
        storage,
        config,
        logger,
        runProcess: run as unknown as RunProcess,
        tempDir,
      });

      await processor(createJob());

      expect(storage.localPath).toHaveBeenCalledWith('sources/vs_1/video.mp4');
      expect(storage.get).not.toHaveBeenCalled();
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({ args: expect.arrayContaining([storedPath]) }),
      );
      expect(await readdir(tempDir)).toEqual([]);
      await expect(stat(storedPath)).resolves.toBeDefined();
    } finally {
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it('marks the source FAILED on the final attempt and does not rethrow', async () => {
    const repository = createFakeRepository();
    repository.getSource.mockResolvedValue({
      id: 'vs_1',
      storageKey: 'sources/vs_1/video.mp4',
      status: 'PROCESSING',
    });
    const runProcess = vi.fn(async () => ({
      stdout: 'not valid json',
      stderr: '',
      exitCode: 0,
    })) as unknown as RunProcess;

    const processor = createProbeSourceProcessor({
      repository: asRepository(repository),
      storage: createFakeStorage(),
      config,
      logger,
      runProcess,
      tempDir,
    });

    await expect(processor(createJob(2, 3))).resolves.toBeUndefined();

    expect(repository.markSourceFailed).toHaveBeenCalledTimes(1);
    expect(repository.markSourceFailed).toHaveBeenCalledWith(
      'vs_1',
      expect.stringContaining('invalid JSON'),
    );
    expect(repository.markSourceReady).not.toHaveBeenCalled();
    expect(await readdir(tempDir)).toEqual([]);
  });

  it('rethrows on a non-final attempt without marking the source FAILED', async () => {
    const repository = createFakeRepository();
    repository.getSource.mockResolvedValue({
      id: 'vs_1',
      storageKey: 'sources/vs_1/video.mp4',
      status: 'PROCESSING',
    });
    const runProcess = vi.fn(async () => ({
      stdout: 'not valid json',
      stderr: '',
      exitCode: 0,
    })) as unknown as RunProcess;

    const processor = createProbeSourceProcessor({
      repository: asRepository(repository),
      storage: createFakeStorage(),
      config,
      logger,
      runProcess,
      tempDir,
    });

    await expect(processor(createJob(0, 3))).rejects.toThrow(/invalid JSON/);
    expect(repository.markSourceFailed).not.toHaveBeenCalled();
    expect(repository.markSourceReady).not.toHaveBeenCalled();
    expect(await readdir(tempDir)).toEqual([]);
  });

  it('removes the temp file and does not mark READY when the download fails', async () => {
    const repository = createFakeRepository();
    repository.getSource.mockResolvedValue({
      id: 'vs_1',
      storageKey: 'sources/vs_1/video.mp4',
      status: 'PROCESSING',
    });
    const storage = createFakeStorage();
    const failingStream = new Readable({
      read() {
        this.destroy(new Error('storage read failed'));
      },
    });
    vi.mocked(storage.get).mockResolvedValue({ stream: failingStream, sizeBytes: 10 });

    const processor = createProbeSourceProcessor({
      repository: asRepository(repository),
      storage,
      config,
      logger,
      runProcess: vi.fn() as unknown as RunProcess,
      tempDir,
    });

    await expect(processor(createJob(0, 3))).rejects.toThrow(/storage read failed/);
    expect(repository.markSourceReady).not.toHaveBeenCalled();
    expect(repository.markSourceFailed).not.toHaveBeenCalled();
    expect(await readdir(tempDir)).toEqual([]);
  });

  it('removes the temp file and does not mark READY when ffprobe fails', async () => {
    const repository = createFakeRepository();
    repository.getSource.mockResolvedValue({
      id: 'vs_1',
      storageKey: 'sources/vs_1/video.mp4',
      status: 'PROCESSING',
    });
    const runProcess = vi
      .fn()
      .mockRejectedValue(new Error('ffprobe exploded')) as unknown as RunProcess;

    const processor = createProbeSourceProcessor({
      repository: asRepository(repository),
      storage: createFakeStorage(),
      config,
      logger,
      runProcess,
      tempDir,
    });

    await expect(processor(createJob(0, 3))).rejects.toThrow(/ffprobe exploded/);
    expect(repository.markSourceReady).not.toHaveBeenCalled();
    expect(repository.markSourceFailed).not.toHaveBeenCalled();
    expect(await readdir(tempDir)).toEqual([]);
  });

  it('returns quietly when the source no longer exists', async () => {
    const repository = createFakeRepository();
    repository.getSource.mockResolvedValue(null);
    const storage = createFakeStorage();
    const runProcess = vi.fn() as unknown as RunProcess;

    const processor = createProbeSourceProcessor({
      repository: asRepository(repository),
      storage,
      config,
      logger,
      runProcess,
      tempDir,
    });

    await expect(processor(createJob())).resolves.toBeUndefined();
    expect(storage.get).not.toHaveBeenCalled();
    expect(repository.markSourceFailed).not.toHaveBeenCalled();
  });

  it('does nothing when the source is already READY', async () => {
    const repository = createFakeRepository();
    repository.getSource.mockResolvedValue({
      id: 'vs_1',
      storageKey: 'sources/vs_1/video.mp4',
      status: 'READY',
    });
    const storage = createFakeStorage();
    const runProcess = vi.fn() as unknown as RunProcess;

    const processor = createProbeSourceProcessor({
      repository: asRepository(repository),
      storage,
      config,
      logger,
      runProcess,
      tempDir,
    });

    await expect(processor(createJob())).resolves.toBeUndefined();
    expect(storage.get).not.toHaveBeenCalled();
    expect(repository.markSourceReady).not.toHaveBeenCalled();
    expect(repository.markSourceFailed).not.toHaveBeenCalled();
  });

  it('rejects invalid job payloads with ValidationError', async () => {
    const repository = createFakeRepository();
    const processor = createProbeSourceProcessor({
      repository: asRepository(repository),
      storage: createFakeStorage(),
      config,
      logger,
      runProcess: vi.fn() as unknown as RunProcess,
      tempDir,
    });

    const job = {
      id: 'probe-bad',
      data: {},
      attemptsMade: 0,
      opts: { attempts: 1 },
    } as unknown as Job<ProbeSourceJobData>;

    await expect(processor(job)).rejects.toBeInstanceOf(ValidationError);
    expect(repository.getSource).not.toHaveBeenCalled();
  });
});
