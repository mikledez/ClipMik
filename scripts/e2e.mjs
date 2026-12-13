// End-to-end check against a running ClipMik (web + worker + Postgres + Redis).
//
//   pnpm infra:up && pnpm db:migrate:deploy
//   pnpm dev:worker &  pnpm --filter @clipmik/web start &   (or `pnpm dev`)
//   pnpm e2e
//
// Generates a small 1280x720 MPEG-TS fixture (Twitch-style) in the first
// IMPORT_DIRS entry, imports it over HTTP, checks Range streaming, creates a
// clip, waits for the worker to render it, downloads it, and verifies the MP4
// with ffprobe. Exits non-zero on any failure.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config as loadEnv } from 'dotenv';

const root = fileURLToPath(new URL('..', import.meta.url));
loadEnv({ path: join(root, '.env'), quiet: true });

const base = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`;
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH ?? 'ffprobe';
const firstImportDir = (process.env.IMPORT_DIRS ?? './.data/imports').split(',')[0].trim();
const importDir = isAbsolute(firstImportDir) ? firstImportDir : resolve(root, firstImportDir);

const CLIP_START_MS = 5_000;
const CLIP_END_MS = 12_500;
const TIMEOUT_MS = Number(process.env.E2E_TIMEOUT_MS ?? 180_000);

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function api(path, init) {
  const response = await fetch(`${base}${path}`, init);
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

async function poll(path, done, label) {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    const { body } = await api(path);
    if (done(body)) {
      return body;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(body)}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

function post(path, body) {
  return api(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function main() {
  const health = await api('/api/health');
  assert(health.status === 200, `health is 200 (got ${health.status} ${JSON.stringify(health.body)})`);
  console.log('✓ health', health.body);

  mkdirSync(importDir, { recursive: true });
  const fixture = join(importDir, `e2e-${Date.now()}.ts`);
  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
    '-f', 'mpegts', fixture,
  ]);
  console.log('✓ fixture', fixture);

  const work = mkdtempSync(join(tmpdir(), 'clipmik-e2e-'));
  try {
    // Security: paths outside IMPORT_DIRS are refused.
    const outside = join(work, 'outside.ts');
    writeFileSync(outside, 'not a video');
    const refused = await post('/api/imports', { path: outside });
    assert(refused.status === 400, `import outside IMPORT_DIRS refused (got ${refused.status})`);
    console.log('✓ import outside IMPORT_DIRS refused');

    const imported = await post('/api/imports', { path: fixture, title: 'E2E recording' });
    assert(imported.status === 201, `import 201 (got ${imported.status} ${JSON.stringify(imported.body)})`);
    const sourceId = imported.body.id;
    console.log('✓ imported', sourceId);

    const source = await poll(`/api/sources/${sourceId}`, (s) => s?.status !== 'PROCESSING', 'probe');
    assert(source.status === 'READY', `source READY (got ${source.status}: ${source.error})`);
    assert(source.width === 1280 && source.height === 720, 'source is 1280x720');
    assert(Math.abs(source.durationMs - 20_000) < 500, `source ~20s (got ${source.durationMs})`);
    console.log('✓ probed', { durationMs: source.durationMs, width: source.width, height: source.height });

    const ranged = await fetch(`${base}/api/sources/${sourceId}/stream`, {
      headers: { range: 'bytes=100-199' },
    });
    const rangedBytes = new Uint8Array(await ranged.arrayBuffer());
    assert(ranged.status === 206, `range 206 (got ${ranged.status})`);
    assert(rangedBytes.length === 100, 'range body is 100 bytes');
    assert(
      ranged.headers.get('content-range') === `bytes 100-199/${source.sizeBytes}`,
      `content-range (got ${ranged.headers.get('content-range')})`,
    );
    assert(ranged.headers.get('content-length') === '100', 'content-length 100');
    const unsatisfiable = await fetch(`${base}/api/sources/${sourceId}/stream`, {
      headers: { range: `bytes=${source.sizeBytes}-` },
    });
    await unsatisfiable.arrayBuffer();
    assert(unsatisfiable.status === 416, `range past end is 416 (got ${unsatisfiable.status})`);
    console.log('✓ range streaming (206, 416)');

    const tooLong = await post('/api/clips', {
      videoSourceId: sourceId, title: 'too long', start: '0', end: '00:00:30', preset: 'vertical-9x16',
    });
    assert(tooLong.status === 400, `clip past source end refused (got ${tooLong.status})`);

    const created = await post('/api/clips', {
      videoSourceId: sourceId,
      title: 'E2E clip',
      start: '00:00:05',
      end: '00:00:12.5',
      preset: 'vertical-9x16',
    });
    assert(created.status === 201, `clip 201 (got ${created.status} ${JSON.stringify(created.body)})`);
    const clipId = created.body.id;
    console.log('✓ clip queued', clipId);

    const clip = await poll(
      `/api/clips/${clipId}`,
      (c) => c?.status === 'COMPLETED' || c?.status === 'FAILED',
      'render',
    );
    assert(clip.status === 'COMPLETED', `clip COMPLETED (got ${clip.status}: ${clip.error})`);
    console.log('✓ rendered', { progress: clip.progress, outputDurationMs: clip.outputDurationMs });

    const download = await fetch(`${base}/api/clips/${clipId}/download`);
    assert(download.status === 200, `download 200 (got ${download.status})`);
    assert(download.headers.get('content-type') === 'video/mp4', 'download is video/mp4');
    assert(
      (download.headers.get('content-disposition') ?? '').startsWith('attachment;'),
      'download is an attachment',
    );
    const output = join(work, 'clip.mp4');
    writeFileSync(output, new Uint8Array(await download.arrayBuffer()));

    const probe = JSON.parse(
      execFileSync(ffprobe, [
        '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', output,
      ]).toString(),
    );
    const video = probe.streams.find((s) => s.codec_type === 'video');
    const audio = probe.streams.find((s) => s.codec_type === 'audio');
    const durationMs = Math.round(Number(probe.format.duration) * 1000);
    assert(video?.codec_name === 'h264', 'h264 video');
    assert(video.width === 1080 && video.height === 1920, `1080x1920 (got ${video.width}x${video.height})`);
    assert(audio?.codec_name === 'aac', 'aac audio');
    assert(
      Math.abs(durationMs - (CLIP_END_MS - CLIP_START_MS)) <= 350,
      `duration ~7500ms (got ${durationMs})`,
    );
    console.log('✓ downloaded clip verified', { width: video.width, height: video.height, durationMs });
    console.log('\nE2E PASSED');
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(fixture, { force: true });
  }
}

main().catch((error) => {
  console.error(`\nE2E FAILED: ${error.message}`);
  process.exit(1);
});
