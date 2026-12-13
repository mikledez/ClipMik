import { getDeps } from '@/server/context';
import { getHealth } from '@/server/handlers';
import { json } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    const { status, body } = await getHealth(await getDeps());
    return json(body, status);
  } catch {
    // Configuration or connection setup failed before any check could run.
    return json({ status: 'error', db: 'error', redis: 'error' }, 503);
  }
}
