# M1 remediation — task plan

Status: approved by the user (task brief of 2026-12-12 authorizes implementation).
Supersedes `slice-3-web-and-devops.md` where they differ (browser upload,
CodeQL/Gitleaks/Dependabot/templates are dropped; local-path import instead).

## Decisions

- Local import only (no browser upload). Allowed roots come from `IMPORT_DIRS`
  (comma-separated; default `./.data/imports`). A path is accepted only if its
  realpath is inside a root's realpath, it is a regular file, and its magic
  bytes are an allowed container. Import publishes into storage via hardlink →
  `copyFile(FICLONE)` (APFS clone) → plain copy fallback. No schema change.
- `Storage.localPath?(key)`: optional capability; LocalStorage returns the
  validated absolute path (no symlink). Worker probes/renders in place and
  falls back to `downloadToTemp` when the driver lacks it.
- `runProcess`: stderr is kept as a bounded tail and never fails a run;
  stdout retention can be disabled (`retainStdout: false`) for render.
- Render job id becomes `render-<clipId>` (consistent with `probe-<id>`).
- `MAX_UPLOAD_MB` removed (no uploads). Stale comments fixed.

## Tasks

T1 (OpenCode) runProcess output limits — `apps/worker/src/process.ts`, tests.
T2 (OpenCode) .ts/.flv containers — `packages/core/src/upload/containers.ts`, tests.
T3 docker/compose.yaml (Postgres 17, Redis 7, 127.0.0.1, healthchecks, volumes).
T4 Storage `localPath` + `importLocalFile`; worker uses localPath.
T5 Config cleanup, renderJobId, `IMPORT_DIRS`.
T6 `packages/queue` (producer moved from worker).
T7 `apps/web` API (health, imports, sources, clips, stream w/ Range, download).
T8 UI.
T9 Real Redis/Postgres integration + E2E script.
T10 CI workflow. T11 README.
