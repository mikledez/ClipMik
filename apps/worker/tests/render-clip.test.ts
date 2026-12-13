import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Job } from 'bullmq';
import {
  createLogger,
  parseConfig,
  ValidationError,
  type RenderClipJobData,
  type Storage,
} from '@clipmik/core';

import type { RunProcess, RunProcessOptions } from '../src/process';
import {
  createRenderClipProcessor,
  RANGE_INVALID_MESSAGE,
  SOURCE_UNAVAILABLE_MESSAGE,
  type RenderClipDeps,
} from '../src/render-clip';
import type { RenderInput, WorkerRepository } from '../src/repository';

const logger = createLogger({ level: 'error', sink: () => undefined });
const config = parseConfig({});
const CLIP_KEY = 'clips/clip_1/vertical-9x16.mp4';

function probeJson(durationSeconds: number): string {
  return JSON.stringify({
    streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920 }],
    format: { duration: String(durationSeconds) },
  });
}

function renderInput(overrides: Partial<RenderInput> = {}): RenderInput {
  return {
    id: 'clip_1',
    status: 'QUEUED',
    queueJobId: 'clip_1',
    startMs: 1_000,
    endMs: 11_000,
    preset: 'vertical-9x16',
    source: { status: 'READY', storageKey: 'sources/vs_1/video.mp4', durationMs: 60_000 },
    ...overrides,
  };
}

function createFakeRepository(input: RenderInput | null = renderInput()) {
  return {
    getRenderInput: vi.fn().mockResolvedValue(input),
    claimClip: vi.fn().mockResolvedValue(true),
    updateClipProgress: vi.fn().mockResolvedValue(1),
    completeClip: vi.fn().mockResolvedValue(1),
    failClip: vi.fn().mockResolvedValue(1),
  };
}

function createJob(attemptsMade = 0, attempts = 3): Job<RenderClipJobData> {
  return {
    id: 'clip_1',
    data: { clipId: 'clip_1' },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<RenderClipJobData>;
}

interface FfmpegBehaviour {
  /** Progress text written to stdout before exiting. */
  progress?: string[];
  /** Reject instead of producing output. */
  fail?: Error;
  /** Never settle until the signal aborts. */
  hang?: boolean;
  /** Duration ffprobe reports for the output, in seconds. */
  outputSeconds?: number;
}

/** Fake runProcess: ffmpeg writes the output file; ffprobe reports a duration. */
function createFakeRunProcess(behaviour: FfmpegBehaviour = {}) {
  const calls: RunProcessOptions[] = [];
  const run = vi.fn(async (options: RunProcessOptions) => {
    calls.push(options);
    if (options.command === config.ffprobePath) {
      return { stdout: probeJson(behaviour.outputSeconds ?? 10), stderr: '', exitCode: 0 };
    }
    if (behaviour.hang) {
      await new Promise<never>((_, reject) => {
        options.signal?.addEventListener('abort', () =>
          reject(new Error('Command ffmpeg was aborted')),
        );
      });
    }
    if (behaviour.fail) {
      throw behaviour.fail;
    }
    for (const chunk of behaviour.progress ?? []) {
      options.onStdout?.(chunk);
    }
    const outputPath = options.args[options.args.length - 1] as string;
    await writeFile(outputPath, 'rendered bytes');
    return { stdout: '', stderr: '', exitCode: 0 };
  });
  return { run: run as unknown as RunProcess, calls, mock: run };
}

describe('createRenderClipProcessor', () => {
  let tempDir: string;
  let stagingDir: string;
  let storage: Storage & {
    get: ReturnType<typeof vi.fn>;
    createStagingPath: ReturnType<typeof vi.fn>;
    commitFile: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'clipmik-render-temp-'));
    stagingDir = await mkdtemp(join(tmpdir(), 'clipmik-render-staging-'));
    let staged = 0;
    storage = {
      get: vi.fn(async () => ({
        stream: Readable.from([Buffer.from('source bytes')]),
        sizeBytes: 12,
      })),
      createStagingPath: vi.fn(async () => {
        const path = join(stagingDir, `render-${(staged += 1)}.part`);
        await writeFile(path, '');
        return path;
      }),
      commitFile: vi.fn(async (path: string) => {
        await rm(path);
        return { sizeBytes: 14 };
      }),
      delete: vi.fn().mockResolvedValue(undefined),
    } as unknown as typeof storage;
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    await rm(stagingDir, { recursive: true, force: true });
  });

  function processorFor(
    repository: ReturnType<typeof createFakeRepository>,
    runProcess: RunProcess,
    overrides: Partial<RenderClipDeps> = {},
  ) {
    return createRenderClipProcessor({
      repository: repository as unknown as WorkerRepository,
      storage,
      config,
      logger,
      runProcess,
      tempDir,
      ...overrides,
    });
  }

  async function expectNoLeftovers(): Promise<void> {
    expect(await readdir(tempDir)).toEqual([]);
    expect(await readdir(stagingDir)).toEqual([]);
  }

  it('renders, verifies, publishes, and completes the clip', async () => {
    const repository = createFakeRepository();
    const ffmpeg = createFakeRunProcess();

    await processorFor(repository, ffmpeg.run)(createJob());

    expect(repository.claimClip).toHaveBeenCalledWith('clip_1', 'clip_1');
    expect(storage.get).toHaveBeenCalledWith('sources/vs_1/video.mp4');
    const ffmpegCall = ffmpeg.calls[0];
    expect(ffmpegCall?.command).toBe(config.ffmpegPath);
    expect(ffmpegCall?.args).toEqual(expect.arrayContaining(['-ss', '1.000000', '-t', '10.000000']));
    expect(ffmpeg.calls[1]?.command).toBe(config.ffprobePath);
    expect(storage.commitFile).toHaveBeenCalledWith(expect.stringContaining(stagingDir), CLIP_KEY);
    expect(repository.completeClip).toHaveBeenCalledWith('clip_1', {
      outputStorageKey: CLIP_KEY,
      outputSizeBytes: 14,
      outputDurationMs: 10_000,
    });
    expect(repository.failClip).not.toHaveBeenCalled();
    await expectNoLeftovers();
  });

  it('renders from a locally available source without copying or deleting it', async () => {
    const storageDir = await mkdtemp(join(tmpdir(), 'clipmik-render-source-'));
    try {
      const storedPath = join(storageDir, 'source.mp4');
      await writeFile(storedPath, 'source bytes');
      storage.localPath = vi.fn(async () => storedPath);

      const repository = createFakeRepository();
      const ffmpeg = createFakeRunProcess();

      await processorFor(repository, ffmpeg.run)(createJob());

      expect(storage.localPath).toHaveBeenCalledWith('sources/vs_1/video.mp4');
      expect(storage.get).not.toHaveBeenCalled();
      const ffmpegCall = ffmpeg.calls[0];
      expect(ffmpegCall?.args).toEqual(expect.arrayContaining([storedPath]));
      expect(ffmpegCall?.retainStdout).toBe(false);
      expect(await readdir(tempDir)).toEqual([]);
      expect(await readFile(storedPath, 'utf8')).toBe('source bytes');
      await expectNoLeftovers();
    } finally {
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it('writes throttled progress capped below 100', async () => {
    const repository = createFakeRepository();
    let clock = 0;
    const ffmpeg = createFakeRunProcess({
      progress: [
        'out_time_us=500000\nprogress=continue\n', // 5% at t=0 -> written
        'out_time_us=1000000\nprogress=continue\n', // 10% but too soon -> skipped
        'out_time_us=5000000\nprogress=continue\n', // 50% after 2s -> written
        'out_time_us=5200000\nprogress=continue\n', // +2 points -> skipped
        'out_time_us=10000000\nprogress=end\n', // 100% -> capped at 99
      ],
    });
    const times = [0, 1_000, 3_000, 6_000, 9_000];
    const now = () => times[clock++] ?? 10_000;

    await processorFor(repository, ffmpeg.run, { now })(createJob());

    expect(repository.updateClipProgress.mock.calls).toEqual([
      ['clip_1', 5],
      ['clip_1', 50],
      ['clip_1', 99],
    ]);
  });

  it('fails the clip without retry when the source FAILED', async () => {
    const repository = createFakeRepository(
      renderInput({ source: { status: 'FAILED', storageKey: 's', durationMs: null } }),
    );
    const ffmpeg = createFakeRunProcess();

    await processorFor(repository, ffmpeg.run)(createJob());

    expect(repository.failClip).toHaveBeenCalledWith('clip_1', SOURCE_UNAVAILABLE_MESSAGE);
    expect(repository.claimClip).not.toHaveBeenCalled();
    expect(ffmpeg.mock).not.toHaveBeenCalled();
  });

  it('fails the clip without retry when the range exceeds the source', async () => {
    const repository = createFakeRepository(renderInput({ endMs: 70_000 }));
    const ffmpeg = createFakeRunProcess();

    await processorFor(repository, ffmpeg.run)(createJob());

    expect(repository.failClip).toHaveBeenCalledWith('clip_1', RANGE_INVALID_MESSAGE);
    expect(ffmpeg.mock).not.toHaveBeenCalled();
  });

  it('retries while the source is still PROCESSING', async () => {
    const repository = createFakeRepository(
      renderInput({ source: { status: 'PROCESSING', storageKey: 's', durationMs: null } }),
    );
    const ffmpeg = createFakeRunProcess();

    await expect(processorFor(repository, ffmpeg.run)(createJob(0, 3))).rejects.toThrow(
      /still being processed/,
    );
    expect(repository.claimClip).not.toHaveBeenCalled();
    expect(repository.failClip).not.toHaveBeenCalled();
  });

  it('does nothing when the clip cannot be claimed', async () => {
    const repository = createFakeRepository();
    repository.claimClip.mockResolvedValue(false);
    const ffmpeg = createFakeRunProcess();

    await processorFor(repository, ffmpeg.run)(createJob());

    expect(storage.get).not.toHaveBeenCalled();
    expect(repository.failClip).not.toHaveBeenCalled();
  });

  it('returns quietly for missing or terminal clips', async () => {
    const ffmpeg = createFakeRunProcess();
    await processorFor(createFakeRepository(null), ffmpeg.run)(createJob());

    const done = createFakeRepository(renderInput({ status: 'COMPLETED' }));
    await processorFor(done, ffmpeg.run)(createJob());

    expect(done.claimClip).not.toHaveBeenCalled();
    expect(ffmpeg.mock).not.toHaveBeenCalled();
  });

  it('rethrows an ffmpeg failure on a non-final attempt without failing the clip', async () => {
    const repository = createFakeRepository();
    const ffmpeg = createFakeRunProcess({ fail: new Error('Command ffmpeg exited with code 1') });

    await expect(processorFor(repository, ffmpeg.run)(createJob(0, 3))).rejects.toThrow(
      /exited with code 1/,
    );
    expect(repository.failClip).not.toHaveBeenCalled();
    await expectNoLeftovers();
  });

  it('fails the clip on the final attempt and does not rethrow', async () => {
    const repository = createFakeRepository();
    const ffmpeg = createFakeRunProcess({ fail: new Error('Command ffmpeg exited with code 1') });

    await processorFor(repository, ffmpeg.run)(createJob(2, 3));

    expect(repository.failClip).toHaveBeenCalledWith(
      'clip_1',
      expect.stringContaining('exited with code 1'),
    );
    expect(repository.completeClip).not.toHaveBeenCalled();
    await expectNoLeftovers();
  });

  it('reports a timeout as a render failure', async () => {
    const repository = createFakeRepository();
    const ffmpeg = createFakeRunProcess({ hang: true });

    await processorFor(repository, ffmpeg.run, { renderTimeoutMs: () => 20 })(createJob(2, 3));

    expect(repository.failClip).toHaveBeenCalledWith(
      'clip_1',
      expect.stringContaining('Render timed out'),
    );
    await expectNoLeftovers();
  });

  it('rethrows a shutdown abort even on the final attempt and never fails the clip', async () => {
    const repository = createFakeRepository();
    const ffmpeg = createFakeRunProcess({ hang: true });
    const controller = new AbortController();
    const run = processorFor(repository, ffmpeg.run)(createJob(2, 3), controller.signal);
    setTimeout(() => controller.abort(), 10);

    await expect(run).rejects.toThrow(/aborted/);
    expect(repository.failClip).not.toHaveBeenCalled();
    await expectNoLeftovers();
  });

  it('rejects output whose duration does not match the requested range', async () => {
    const repository = createFakeRepository();
    const ffmpeg = createFakeRunProcess({ outputSeconds: 4 });

    await processorFor(repository, ffmpeg.run)(createJob(2, 3));

    expect(storage.commitFile).not.toHaveBeenCalled();
    expect(repository.failClip).toHaveBeenCalledWith(
      'clip_1',
      expect.stringContaining('differs from the requested'),
    );
    await expectNoLeftovers();
  });

  it('deletes the published output when the clip was failed meanwhile', async () => {
    const repository = createFakeRepository();
    repository.completeClip.mockResolvedValue(0);
    repository.getRenderInput
      .mockResolvedValueOnce(renderInput())
      .mockResolvedValueOnce(renderInput({ status: 'FAILED' }));
    const ffmpeg = createFakeRunProcess();

    await processorFor(repository, ffmpeg.run)(createJob());

    expect(storage.delete).toHaveBeenCalledWith(CLIP_KEY);
    expect(repository.failClip).not.toHaveBeenCalled();
  });

  it('keeps the output when a duplicate run already completed the clip', async () => {
    const repository = createFakeRepository();
    repository.completeClip.mockResolvedValue(0);
    repository.getRenderInput
      .mockResolvedValueOnce(renderInput({ status: 'RUNNING' }))
      .mockResolvedValueOnce(renderInput({ status: 'COMPLETED' }));
    const ffmpeg = createFakeRunProcess();

    await processorFor(repository, ffmpeg.run)(createJob());

    expect(storage.delete).not.toHaveBeenCalled();
    expect(repository.failClip).not.toHaveBeenCalled();
  });

  it('deletes the published output when completing fails on the final attempt', async () => {
    const repository = createFakeRepository();
    repository.completeClip.mockRejectedValue(new Error('db down'));
    const ffmpeg = createFakeRunProcess();

    await processorFor(repository, ffmpeg.run)(createJob(2, 3));

    expect(repository.failClip).toHaveBeenCalledWith('clip_1', 'db down');
    expect(storage.delete).toHaveBeenCalledWith(CLIP_KEY);
  });

  it('keeps the published output for a retry when completing fails early', async () => {
    const repository = createFakeRepository();
    repository.completeClip.mockRejectedValue(new Error('db down'));
    const ffmpeg = createFakeRunProcess();

    await expect(processorFor(repository, ffmpeg.run)(createJob(0, 3))).rejects.toThrow('db down');

    expect(repository.failClip).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('rethrows a timeout on a non-final attempt so BullMQ retries', async () => {
    const repository = createFakeRepository();
    const ffmpeg = createFakeRunProcess({ hang: true });

    await expect(
      processorFor(repository, ffmpeg.run, { renderTimeoutMs: () => 20 })(createJob(0, 3)),
    ).rejects.toThrow(/Render timed out/);
    expect(repository.failClip).not.toHaveBeenCalled();
    await expectNoLeftovers();
  });

  it('times out a stuck download and cleans up', async () => {
    const repository = createFakeRepository();
    storage.get.mockResolvedValue({
      // A stream that never produces data or ends.
      stream: new Readable({ read() {} }),
      sizeBytes: 12,
    });
    const ffmpeg = createFakeRunProcess();

    await processorFor(repository, ffmpeg.run, { renderTimeoutMs: () => 20 })(createJob(2, 3));

    expect(repository.failClip).toHaveBeenCalledWith(
      'clip_1',
      expect.stringContaining('Render timed out'),
    );
    expect(ffmpeg.mock).not.toHaveBeenCalled();
    await expectNoLeftovers();
  });

  it('rethrows a shutdown abort during download and leaves no temp file', async () => {
    const repository = createFakeRepository();
    storage.get.mockResolvedValue({ stream: new Readable({ read() {} }), sizeBytes: 12 });
    const controller = new AbortController();
    const run = processorFor(repository, createFakeRunProcess().run)(
      createJob(2, 3),
      controller.signal,
    );
    setTimeout(() => controller.abort(), 10);

    await expect(run).rejects.toThrow();
    expect(repository.failClip).not.toHaveBeenCalled();
    await expectNoLeftovers();
  });

  it('fails an empty render output', async () => {
    const repository = createFakeRepository();
    const run = vi.fn(async (options: RunProcessOptions) => {
      // ffmpeg "succeeds" but leaves the staging file empty.
      void options;
      return { stdout: '', stderr: '', exitCode: 0 };
    }) as unknown as RunProcess;

    await processorFor(repository, run)(createJob(2, 3));

    expect(repository.failClip).toHaveBeenCalledWith('clip_1', 'Render produced an empty file');
    expect(storage.commitFile).not.toHaveBeenCalled();
    await expectNoLeftovers();
  });

  it('fails the clip when the source is still PROCESSING on the final attempt', async () => {
    const repository = createFakeRepository(
      renderInput({ source: { status: 'PROCESSING', storageKey: 's', durationMs: null } }),
    );

    await processorFor(repository, createFakeRunProcess().run)(createJob(2, 3));

    expect(repository.failClip).toHaveBeenCalledWith(
      'clip_1',
      'Source video is still being processed',
    );
  });

  it('rejects invalid job payloads with ValidationError', async () => {
    const repository = createFakeRepository();
    const job = { ...createJob(), data: { clipId: '' } } as unknown as Job<RenderClipJobData>;

    await expect(processorFor(repository, createFakeRunProcess().run)(job)).rejects.toThrow(
      ValidationError,
    );
  });
});
