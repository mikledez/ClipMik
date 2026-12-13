import { importSource, listImports } from '@/server/handlers';
import { readJson } from '@/server/http';
import { handle } from '@/server/route';

export const dynamic = 'force-dynamic';

/** Recordings found in IMPORT_DIRS, newest first. */
export const GET = handle((deps) => listImports(deps));

/** Import a recording by local path: `{ path, title? }`. */
export const POST = handle(async (deps, request) => importSource(deps, await readJson(request)), 201);
