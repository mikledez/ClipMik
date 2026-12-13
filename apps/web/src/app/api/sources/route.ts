import { listSources } from '@/server/handlers';
import { handle } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = handle((deps) => listSources(deps));
