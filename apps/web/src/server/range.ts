import { constants as fsConstants } from 'node:fs';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';

/** Inclusive byte range, as in `Content-Range`. */
export interface ByteRange {
  start: number;
  end: number;
}

export type RangeParseResult =
  | { kind: 'none' }
  | { kind: 'range'; range: ByteRange }
  | { kind: 'unsatisfiable' };

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

/**
 * Parse a `Range` header for a resource of `size` bytes. Only a single byte
 * range is supported; multi-range and malformed headers are ignored (served
 * as a full 200 response), which RFC 9110 permits. A syntactically valid
 * range that starts past the end is unsatisfiable (416).
 */
export function parseRange(header: string | null, size: number): RangeParseResult {
  if (header === null) {
    return { kind: 'none' };
  }
  const match = SINGLE_RANGE.exec(header.trim());
  if (match === null) {
    return { kind: 'none' };
  }
  const [, rawStart = '', rawEnd = ''] = match;
  if (rawStart === '' && rawEnd === '') {
    return { kind: 'none' };
  }

  if (rawStart === '') {
    // Suffix range: the last N bytes.
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix === 0 || size === 0) {
      return { kind: 'unsatisfiable' };
    }
    return { kind: 'range', range: { start: Math.max(0, size - suffix), end: size - 1 } };
  }

  const start = Number(rawStart);
  const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return { kind: 'none' };
  }
  if (rawEnd !== '' && Number(rawEnd) < start) {
    return { kind: 'none' };
  }
  if (start >= size) {
    return { kind: 'unsatisfiable' };
  }
  return { kind: 'range', range: { start, end } };
}

export interface ServeFileOptions {
  path: string;
  sizeBytes: number;
  contentType: string;
  rangeHeader: string | null;
  method?: string;
  /** When set, sent as an attachment with this filename. */
  downloadName?: string;
}

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^A-Za-z0-9._-]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Serve a local file with HTTP Range support. The file is streamed from disk
 * in chunks, never buffered whole, so multi-gigabyte recordings are fine.
 */
export async function serveFile(options: ServeFileOptions): Promise<Response> {
  const { path, sizeBytes, contentType, rangeHeader } = options;
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (options.downloadName !== undefined) {
    headers.set('Content-Disposition', contentDisposition(options.downloadName));
  }

  const parsed = parseRange(rangeHeader, sizeBytes);
  if (parsed.kind === 'unsatisfiable') {
    headers.set('Content-Range', `bytes */${sizeBytes}`);
    headers.set('Content-Length', '0');
    return new Response(null, { status: 416, headers });
  }

  const range = parsed.kind === 'range' ? parsed.range : undefined;
  const status = range === undefined ? 200 : 206;
  const length = range === undefined ? sizeBytes : range.end - range.start + 1;
  headers.set('Content-Length', String(length));
  if (range !== undefined) {
    headers.set('Content-Range', `bytes ${range.start}-${range.end}/${sizeBytes}`);
  }

  if (options.method === 'HEAD' || length === 0) {
    return new Response(null, { status, headers });
  }

  // O_NOFOLLOW: storage already rejects symlinked objects; this closes the
  // window between that check and the open.
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  // The stream owns the handle and closes it on end, error, or cancel.
  const nodeStream = handle.createReadStream({ ...(range ?? {}), autoClose: true });
  const body = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  return new Response(body, { status, headers });
}
