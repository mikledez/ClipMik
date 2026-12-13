import { NextResponse, type NextRequest } from 'next/server';

import { checkRequest } from './server/guard';

/** Runs before every request; see `server/guard.ts` for the threat model. */
export function proxy(request: NextRequest): NextResponse {
  const verdict = checkRequest({
    method: request.method,
    host: request.headers.get('host'),
    origin: request.headers.get('origin'),
  });
  if (!verdict.ok) {
    return NextResponse.json(
      { error: { code: 'FORBIDDEN', message: verdict.reason } },
      { status: verdict.status },
    );
  }
  return NextResponse.next();
}
