import { createClip, listClips } from '@/server/handlers';
import { readJson } from '@/server/http';
import { handle } from '@/server/route';

export const dynamic = 'force-dynamic';

/** `?videoSourceId=` filters by source. */
export const GET = handle((deps, request) => listClips(deps, new URL(request.url)));

/** `{ videoSourceId, title, start, end, preset? }`; timestamps like `1:02:03.5`. */
export const POST = handle(async (deps, request) => createClip(deps, await readJson(request)), 201);
