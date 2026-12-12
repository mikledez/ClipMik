# Slice 2 — Render clips (worker)

Status: **implemented** (approved; see Deviations and Review at the end)

## Goal

The worker turns a `QUEUED` clip into a finished vertical 9:16 MP4 in storage,
reports progress while rendering, and marks the clip `COMPLETED` or `FAILED`.
The reconciler also repairs clips stuck in `RUNNING` (review finding L1).

Out of scope: the web app / API that creates clips and enqueues render jobs,
new presets, S3 storage, deployment.

## What already exists (no change needed)

- `buildClipArgs` (core): ffmpeg args with input seek, 9:16 cover-crop, x264/AAC,
  `-progress pipe:1`.
- `buildClipKey(clipId)` → `clips/<id>/vertical-9x16.mp4`.
- Storage `createStagingPath` + `commitFile` (atomic publish).
- Repository: `getClip`, `claimClip`, `updateClipProgress`, `completeClip`,
  `failClip`, `failStaleClip`. `enqueueRender` in `queue.ts`.
- Dispatcher already routes `render-clip` to an optional `render` processor;
  shutdown requeue (`runRequeueingOnAbort`) already applies to every job.

## Files to change

| File | Change |
|---|---|
| `packages/core/src/ffmpeg/progress.ts` (new) | Pure parser for ffmpeg `-progress` output: buffers partial lines, returns `outTimeMs` and `done` |
| `packages/core/src/ffmpeg/progress.test.ts` (new) | Parser tests: split chunks, `out_time_us`/`out_time_ms`, `N/A`, `progress=end` |
| `packages/core/src/index.ts` | Export the parser |
| `apps/worker/src/temp-file.ts` (new) | `downloadToTemp(storage, key, dir, prefix, signal)`, extracted from probe-source so render reuses it (0700 dir, 0600 file, abort-aware) |
| `apps/worker/src/probe-source.ts` | Use `downloadToTemp` (behaviour unchanged) |
| `apps/worker/src/render-clip.ts` (new) | Render processor (below) |
| `apps/worker/src/repository.ts` | `getRenderInput(clipId)`: clip fields + source `status`, `storageKey`, `durationMs`. `findStaleClips` also returns `RUNNING` |
| `apps/worker/src/reconcile.ts` | Reconcile `RUNNING` clips; fail `QUEUED` clips with no job id |
| `apps/worker/src/temp-sweep.ts` | Also sweep stale `render-*` temp files |
| `apps/worker/src/main.ts` | Wire `render` into the dispatcher; sweep the storage staging dir at startup |
| `apps/worker/tests/render-clip.test.ts` (new) | Unit tests with fakes |
| `apps/worker/tests/render-clip.ffmpeg.test.ts` (new) | Real ffmpeg end-to-end; skipped when ffmpeg/ffprobe are missing |
| `apps/worker/tests/reconcile.test.ts`, `temp-sweep.test.ts`, `repository.db.test.ts` | New cases |

No Prisma schema change, no new dependencies, no config change.

## Render processor steps

1. Validate job data (`renderClipJobDataSchema`); invalid → `ValidationError`.
2. `getRenderInput`. Missing clip → return. Clip `COMPLETED`/`FAILED` → return (idempotent).
3. Source not `READY`: `FAILED` or missing → `failClip("Source video is not available")`,
   return (no retry). `PROCESSING` → throw (retry; it may become ready).
4. Re-check the range against the source: `endMs <= source.durationMs`, length within
   `[minClipDurationMs, maxClipDurationMs]`. Out of range → `failClip`, return.
5. `claimClip(id, job.id)`. Not claimed (job id mismatch / terminal) → return.
6. Download source to a temp file (`render-*`).
7. Run ffmpeg with `buildClipArgs` writing to `storage.createStagingPath('render')`.
   - Progress from stdout → percent of clip length, clamped 0–99, written with
     `updateClipProgress` at most every 2 s and only when it rises by ≥ 5 points.
   - Render timeout: `max(5 min, 20 × clip length)` combined with the shutdown
     signal (`AbortSignal.any`). Timeout counts as a normal failure; only the
     shutdown signal triggers requeue.
   - Raise the output buffer cap for this process (ffmpeg stderr on long renders).
8. Verify the output with ffprobe: duration within `outputDurationToleranceMs` of
   `endMs - startMs`, size > 0. Mismatch → `MediaError`.
9. `commitFile(staging, buildClipKey(id))`, then `completeClip`. If `completeClip`
   returns 0 (clip was failed/deleted meanwhile) → delete the committed file.
10. Errors: shutdown abort → rethrow (requeued). Final attempt → `failClip(message)`
    and return. Otherwise rethrow (BullMQ retries).
11. `finally`: remove the temp source and any uncommitted staging file.

## Reconciler (L1)

- `findStaleClips` returns `QUEUED` and `RUNNING` rows older than the cutoff.
- Decision is by queue job state, as for sources: job `waiting/active/delayed` →
  leave alone (a long render stays `active`, and BullMQ renews its lock).
  Job missing / `failed` / `completed` → `failStaleClip(id, <status read>, msg)`.
- `QUEUED` clip with `queueJobId = null`: fail it ("Render job was never queued;
  create a new clip") instead of skipping it forever. This is a behaviour change
  from slice 1's "log and skip".

## Risks

- **ffmpeg is not installed on this machine.** Unit tests use fakes; the real
  render test will be skipped, so actual encoding is unverified until ffmpeg is
  installed (`brew install ffmpeg`, then `pnpm test`).
- Input seek (`-ss` before `-i`) cuts on the nearest keyframe for audio/video
  sync; the duration check tolerates this via `outputDurationToleranceMs`.
- Progress writes bump `updatedAt`; the reconciler relies on job state, not on
  freshness, so this is safe.
- Very large sources are downloaded to temp before rendering (same as probe);
  fine for local storage, revisit for S3.

## Tests and acceptance criteria

- `pnpm lint && pnpm typecheck && pnpm test` pass; `pnpm test:db` passes against
  a temp Postgres.
- Render unit tests cover: happy path (progress throttled, file committed,
  `COMPLETED` with size/duration), source `FAILED`, source `PROCESSING` (retry),
  range beyond source, claim refused, ffmpeg failure non-final (rethrow, no
  `FAILED`) and final (`FAILED`, no rethrow), timeout, shutdown abort (rethrow,
  no `FAILED`), duration mismatch, `completeClip` = 0 deletes output, temp and
  staging files removed in every path.
- Reconcile tests: `RUNNING` + active job untouched; `RUNNING` + failed/missing
  job → `FAILED`; `QUEUED` + null job id → `FAILED`.
- Independent review by a reviewer subagent on the final diff; fix confirmed
  findings once.

## Deviations from the plan

- `buildClipArgs` now passes `-f mp4`: staging files end in `.part`, so FFmpeg
  cannot infer the container from the extension.
- The render deadline covers download, render and output verification (one
  `AbortSignal.timeout`), not only the FFmpeg run.
- Startup sweep of storage staging is limited to `render-*.part` files; the
  shared `sweepStaging` would also remove the web process's in-flight uploads.
- Progress writes are chained (ordered, never overlapping) instead of dropped
  while a write is in flight.

## Review (independent subagent) and fixes

1. Medium: a duplicate run (stalled job re-delivered) could delete the output of
   a clip the other run had completed. Fixed: re-read the clip; keep the output
   if it is `COMPLETED`.
2. Medium: crashed renders left `render-*.part` files in staging. Fixed: startup
   sweep with `RENDER_STAGING_PATTERN`.
3. Low: output orphaned when `completeClip` failed after commit on the final
   attempt. Fixed: delete after `failClip` succeeds.
4. Low: download and verify had no deadline. Fixed (see Deviations).
5. Low: missing tests. Added: non-final timeout, stuck download, abort during
   download, empty output, PROCESSING on final attempt, completeClip failures.
