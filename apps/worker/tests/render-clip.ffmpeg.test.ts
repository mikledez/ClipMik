import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Job } from 'bullmq';
import {
  buildProbeArgs,
  createLogger,
  LocalStorage,
  parseConfig,
  parseProbeJson,
  type RenderClipJobData,
} from '@clipmik/core';

import { runProcess } from '../src/process';
import { createRenderClipProcessor } from '../src/render-clip';
import type { RenderInput, WorkerRepository } from '../src/repository';

/**
 * End-to-end render with the real FFmpeg/FFprobe binaries and local storage.
 * Skipped when either binary is missing so the suite stays hermetic on CI
 * images without FFmpeg.
 */
const config = parseConfig({});
const hasBinary = (command: string) =>
  spawnSync(command, ['-version'], { stdio: 'ignore' }).status === 0;
const ffmpegAvailable = hasBinary(config.ffmpegPath) && hasBinary(config.ffprobePath);

describe.skipIf(!ffmpegAvailable)('render-clip with real FFmpeg', () => {
  let root: string;
  let storage: LocalStorage;
  const sourceKey = 'sources/vs_e2e/source.mp4';

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'clipmik-render-e2e-'));
    storage = new LocalStorage({ baseDir: join(root, 'storage') });
    await storage.ensureReady();

    // 4s landscape test pattern with a tone, written through staging like an upload.
    const staging = await storage.createStagingPath('upload');
    await runProcess({
      command: config.ffmpegPath,
      args: [
        '-hide_banner', '-nostdin',
        '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=25:duration=4',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-shortest', '-f', 'mp4', '-y', staging,
      ],
    });
    await storage.commitFile(staging, sourceKey);
  }, 60_000);

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('renders a 9:16 clip of the requested length and completes it', async () => {
    const input: RenderInput = {
      id: 'clip_e2e',
      status: 'QUEUED',
      queueJobId: 'clip_e2e',
      startMs: 1_000,
      endMs: 3_000,
      preset: 'vertical-9x16',
      source: { status: 'READY', storageKey: sourceKey, durationMs: 4_000 },
    };
    const repository = {
      getRenderInput: vi.fn().mockResolvedValue(input),
      claimClip: vi.fn().mockResolvedValue(true),
      updateClipProgress: vi.fn().mockResolvedValue(1),
      completeClip: vi.fn().mockResolvedValue(1),
      failClip: vi.fn().mockResolvedValue(1),
    };
    const tempDir = join(root, 'tmp');

    const processor = createRenderClipProcessor({
      repository: repository as unknown as WorkerRepository,
      storage,
      config,
      logger: createLogger({ level: 'error', sink: () => undefined }),
      runProcess,
      tempDir,
    });

    await processor({
      id: 'clip_e2e',
      data: { clipId: 'clip_e2e' },
      attemptsMade: 2,
      opts: { attempts: 3 },
    } as unknown as Job<RenderClipJobData>);

    expect(repository.failClip).not.toHaveBeenCalled();
    expect(repository.completeClip).toHaveBeenCalledTimes(1);
    const [, completed] = repository.completeClip.mock.calls[0] as [
      string,
      { outputStorageKey: string; outputSizeBytes: number; outputDurationMs: number },
    ];
    expect(completed.outputStorageKey).toBe('clips/clip_e2e/vertical-9x16.mp4');
    expect(completed.outputSizeBytes).toBeGreaterThan(0);
    expect(Math.abs(completed.outputDurationMs - 2_000)).toBeLessThanOrEqual(
      config.outputDurationToleranceMs,
    );

    // Inspect the published file independently of the processor.
    const published = join(root, 'storage', completed.outputStorageKey);
    const probe = parseProbeJson(
      (await runProcess({ command: config.ffprobePath, args: buildProbeArgs(published) })).stdout,
    );
    expect(probe.width).toBe(1080);
    expect(probe.height).toBe(1920);
    expect(probe.hasAudio).toBe(true);

    // Local storage is read in place: no temp copy of the source is ever made.
    expect(await readdir(tempDir).catch(() => [])).toEqual([]);
    expect(await readdir(join(root, 'storage', '.staging'))).toEqual([]);
  }, 60_000);
});
