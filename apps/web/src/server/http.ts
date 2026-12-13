import { AppError } from '@clipmik/core';
import type { Logger } from '@clipmik/core';

import type { ApiErrorBody } from '../lib/api-types';

/** An error that maps directly to an HTTP response. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function errorBody(code: string, message: string, fields?: Record<string, string>): ApiErrorBody {
  return { error: { code, message, ...(fields === undefined ? {} : { fields }) } };
}

/**
 * Convert any thrown value into a JSON error response. Validation and HTTP
 * errors keep their message; anything unexpected is logged and reported
 * generically so internal paths and stack traces never reach the client.
 */
export function toErrorResponse(error: unknown, logger?: Logger): Response {
  if (error instanceof HttpError) {
    return json(errorBody(error.code, error.message, error.fields), error.status);
  }
  if (error instanceof AppError && error.status < 500) {
    return json(errorBody(error.code, error.message), error.status);
  }
  logger?.error('request failed', {
    error: error instanceof Error ? error.message : String(error),
  });
  return json(errorBody('INTERNAL_ERROR', 'Internal server error'), 500);
}

/** Parse a JSON request body, rejecting non-JSON content types. */
export async function readJson(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected an application/json body');
  }
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  }
}

/** Collapse Zod-style issues into `{ field: message }` (first message wins). */
export function issuesToFields(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.map(String).join('.') || 'body';
    fields[key] ??= issue.message;
  }
  return fields;
}
