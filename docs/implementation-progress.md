# Implementation progress — Milestone 1

Plan: `docs/plans/m1-remediation.md`. Branch: `feat/m1-scaffold-clip-pipeline`.

| Task | Owner | State |
|---|---|---|
| Phase 0: push 3 unpushed commits | Claude | done (pushed 786b8d4) |
| T1 FFmpeg output limits (stderr tail, `retainStdout`) | OpenCode, fixed by Claude (TS strictness, flaky test) | done |
| T2 `.ts` / `.flv` containers | OpenCode | done |
| T3 docker/compose.yaml, `infra:up`, `db:migrate:test` | Claude | done, verified with Docker |
| T4 `localPath` / `importFile`, in-place probe/render, import-path checks | OpenCode, reviewed by Claude (macOS realpath test fix) | done |
| T5 config cleanup (`MAX_UPLOAD_MB`, `POSTGRES_*` out; `IMPORT_DIRS` in), `render-<id>` job ids | OpenCode, then Claude removed unused `WEB_HOST` | done |
| T6 `@clipmik/queue` | Claude | done |
| T7 web API + custom server (Range), guard, UI | Claude; unit tests by OpenCode | done |
| T9 real-stack checks + `pnpm e2e` | Claude | done (see below) |
| T10 CI workflow | Claude | written; first run happens on push |
| T11 README | Claude | done |

## Verified on the real stack (Docker Postgres 17 + Redis 7, local FFmpeg)

- `pnpm e2e` passes: 720p MPEG-TS import, probe, 206/416 Range, clip, render,
  download, and an FFprobe check for 1080×1920 H.264/AAC at 7.5 s.
- Import is a hard link (same inode); the worker temp dir stays empty.
- A 1080p FLV probes to READY.
- Worker SIGTERM mid-render: FFmpeg aborted, clip stays RUNNING, job moved to
  `delayed`. After restart it completed on attempt 2.
- Reconciler: a QUEUED clip with no Redis job was marked FAILED.
- Security: `/etc/passwd` → 400, foreign `Host` → 421, cross-origin POST → 403.

## Open items

- UI interactions (player, "Set from player") were not exercised in a real
  browser by an agent; pages render (200) and every API call they make is covered.
- CI is unproven until it runs on GitHub.
- MPEG-TS/FLV cannot play in browsers, so for those files timestamps are typed
  by hand. Next candidate: a remuxed MP4 preview made by the worker.
