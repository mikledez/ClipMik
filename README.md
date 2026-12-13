# ClipMik

ClipMik turns long local stream recordings (Twitch VODs, OBS captures) into
vertical 9:16 clips. You import a recording from disk, pick a start and end
time in the browser, and a background worker renders a 1080×1920 H.264/AAC MP4
that you can preview and download.

It runs entirely on your machine. Milestone 1 has **no authentication**, so
everything binds to `127.0.0.1` only.

## Architecture

```
browser ──► apps/web (Next.js 16 + small Node server, 127.0.0.1:3000)
               │  Prisma            │  BullMQ (enqueue only)
               ▼                    ▼
          PostgreSQL 17  ◄──── Redis 7 ────► apps/worker (FFprobe / FFmpeg)
               ▲                                   │
               └──────────── status, progress ─────┘
                         .data/storage (sources/, clips/)
```

| Path | What it is |
|---|---|
| `apps/web` | UI and JSON API. `server.ts` serves the media endpoints (HTTP Range with exact `Content-Length`; Next 16 strips that header from route handlers) and hands everything else to Next. It never runs FFmpeg. |
| `apps/worker` | One BullMQ worker on the `media` queue: `probe-source` (FFprobe metadata) and `render-clip` (FFmpeg cut + 9:16 reframe, verified with FFprobe). It also runs a reconciler that repairs rows whose queue job was lost, and sweeps temp files at startup. |
| `packages/core` | Shared domain code: config, validation schemas, timestamps, FFmpeg argument builders, local storage, import-path checks. |
| `packages/db` | Prisma schema, migrations, and the client (PostgreSQL driver adapter). |
| `packages/queue` | The shared BullMQ producer used by web and worker. |
| `docker/compose.yaml` | PostgreSQL and Redis for local development. |

### How imports work

Recordings are imported by **local path**; there is no browser upload. A
path is accepted only if, after resolving symlinks, it lies inside one of
`IMPORT_DIRS` (default `./.data/imports`), is a regular file, and its content
(not its extension) is a supported container: MP4/MOV/M4V, MKV, WebM, MPEG-TS
(`.ts`) or FLV. FFprobe then validates the streams.

The file is added to storage by **hard link**, falling back to a copy-on-write
clone (APFS/btrfs) and then a plain copy. A multi-gigabyte recording on the
same volume is therefore never duplicated, and the worker reads the stored
file in place. Import only finished recordings. A hard link shares the file,
so a recorder still writing to it would also change the stored copy.

## Prerequisites

- Node.js ≥ 22.12 and pnpm 10 (`corepack enable`)
- Docker (Docker Desktop on macOS)
- FFmpeg and FFprobe on `PATH` (`brew install ffmpeg`)

## Setup

```sh
pnpm install                 # also generates the Prisma client
cp .env.example .env         # development placeholders; adjust if needed
pnpm infra:up                # Postgres + Redis on 127.0.0.1, waits until healthy
pnpm db:migrate:deploy       # apply migrations to the dev database
```

`pnpm infra:down` stops the containers; data stays in the named volumes. On
first start the Postgres container also creates `clipmik_test` (for
`pnpm test:db`) and `clipmik_shadow` (for `pnpm db:drift`).

All settings live in the repository-root `.env`; see `.env.example` for each
one. Relative paths (`LOCAL_STORAGE_DIR`, `TEMP_DIR`, `IMPORT_DIRS`) are
resolved against the repository root.

## Running

```sh
pnpm dev            # web (http://127.0.0.1:3000) and worker, both in watch mode
```

Or run them separately:

```sh
pnpm dev:worker                      # worker only
pnpm --filter @clipmik/web dev       # web only (dev)
pnpm build && pnpm --filter @clipmik/web start   # web, production build
pnpm --filter @clipmik/worker start  # worker, no watch
```

Check the stack with `curl http://127.0.0.1:3000/api/health`. It returns
`{"status":"ok","db":"ok","redis":"ok"}`, or 503 if either service is down.

## Making a clip

1. Copy or move a recording into `.data/imports/` (or add your recordings
   folder to `IMPORT_DIRS`, for example `IMPORT_DIRS=./.data/imports,/Users/me/Videos/Twitch`).
2. Open http://127.0.0.1:3000, choose the recording (or paste its full path)
   and click **Import**. The status changes from *processing* to *ready* once
   FFprobe has read it.
3. Open the recording. Play it, then use **Set from player** for the start and
   the end, or type timestamps such as `1:02:03.5`. Browsers cannot play
   MPEG-TS or FLV directly; for those files, type the timestamps you found in
   VLC or mpv. Rendering works the same either way.
4. Click **Create clip**. The clip list shows *queued → running (progress) →
   completed* and refreshes automatically.
5. Preview the clip in the page or click **Download**.

Clip length is bounded by `MIN_CLIP_DURATION_MS` and `MAX_CLIP_DURATION_SECONDS`.

### API

| Method | Path | |
|---|---|---|
| GET | `/api/health` | DB and Redis status |
| GET | `/api/imports` | Recordings found in `IMPORT_DIRS` |
| POST | `/api/imports` | `{ "path": "/abs/path.ts", "title"?: "…" }` → 201 source |
| GET | `/api/sources`, `/api/sources/:id` | Sources with status and metadata |
| GET | `/api/sources/:id/stream` | Source video, HTTP Range |
| POST | `/api/clips` | `{ videoSourceId, title, start, end, preset? }` → 201 clip (409 if the source is not ready) |
| GET | `/api/clips[?videoSourceId=]`, `/api/clips/:id` | Clip status, progress, error |
| GET | `/api/clips/:id/video` | Completed clip inline, HTTP Range |
| GET | `/api/clips/:id/download` | Completed clip as an attachment (409 until completed) |

Errors look like `{ "error": { "code", "message", "fields"? } }`.

## Tests

```sh
pnpm lint && pnpm typecheck && pnpm test   # unit tests; the real-FFmpeg render test runs when FFmpeg is installed
pnpm db:migrate:test && pnpm test:db       # database tests against clipmik_test
pnpm db:drift                              # schema vs. migrations
pnpm build                                 # production build
pnpm e2e                                   # needs web + worker running (see below)
```

`pnpm e2e` runs against the live stack. It generates a 20 s 720p MPEG-TS
recording, checks that a path outside `IMPORT_DIRS` is refused, then imports
the file, waits for the probe and checks Range responses (206/416). Finally it
creates a 7.5 s clip, waits for the worker, downloads the MP4 and verifies with
FFprobe that it is 1080×1920 H.264/AAC of the right length.

GitHub Actions (`.github/workflows/ci.yml`) runs all of the above on every
push and pull request, with Postgres and Redis service containers.

## Security model (M1)

- Web and Docker services listen on `127.0.0.1` only.
- Requests whose `Host` is not a loopback name are refused (DNS rebinding), and
  state-changing requests with a foreign `Origin` are refused (cross-site requests).
- Only files inside `IMPORT_DIRS` can be imported, and only stored objects
  (looked up by database id) can be streamed or downloaded. There is no
  endpoint that reads an arbitrary path.
- Credentials in `.env.example` are development placeholders. Never commit `.env`.

## Development workflow

This repository uses the CEW agent workflow (`AGENTS.md`, `.opencode/`,
`opencode.jsonc`): plan, approval, implement, verify, review. Plans and handoff
notes live in `docs/plans/`. OpenCode permissions are not an OS sandbox; see
`AGENTS.md`.
