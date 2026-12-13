/**
 * ClipMik web server: Next.js behind a small Node HTTP server.
 *
 * Why not plain `next start`: Next 16 strips `Content-Length` from every route
 * handler response, and video seeking needs exact `Content-Length` on 206
 * Partial Content replies. The three media endpoints are therefore answered
 * here, with the same handlers and the same request guard; everything else is
 * passed to Next.
 *
 * The server always binds to 127.0.0.1 (no authentication in M1).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import next from 'next';

import { getDeps, loadWebEnv } from './src/server/context';
import { checkRequest } from './src/server/guard';
import { streamSource, serveClip } from './src/server/handlers';
import { toErrorResponse } from './src/server/http';

const HOST = '127.0.0.1';
const MEDIA_ROUTE = /^\/api\/(sources|clips)\/([^/]+)\/(stream|video|download)$/;

loadWebEnv();
const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT ?? 3000);

function toWebRequest(req: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(name, value);
  }
  return new Request(`http://${HOST}:${port}${req.url ?? '/'}`, {
    method: req.method ?? 'GET',
    headers,
  });
}

/** Write a web Response to Node, keeping every header (incl. Content-Length). */
async function send(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  if (response.body === null) {
    res.end();
    return;
  }
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
  // A client that disconnects mid-stream (seeking does this constantly)
  // destroys the source stream and closes its file handle.
  await pipeline(body, res).catch(() => undefined);
}

async function handleMedia(req: IncomingMessage, res: ServerResponse, match: RegExpExecArray): Promise<void> {
  const [, kind, rawId = '', action] = match;
  const request = toWebRequest(req);
  let response: Response;
  let logger;
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response = Response.json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET' } }, { status: 405 });
    } else {
      const deps = await getDeps();
      logger = deps.logger;
      const id = decodeURIComponent(rawId);
      if (kind === 'sources' && action === 'stream') {
        response = await streamSource(deps, id, request);
      } else if (kind === 'clips' && (action === 'video' || action === 'download')) {
        response = await serveClip(deps, id, request, action === 'video' ? 'inline' : 'attachment');
      } else {
        response = Response.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 });
      }
    }
  } catch (error) {
    response = toErrorResponse(error, logger);
  }
  await send(res, response);
}

async function main(): Promise<void> {
  const app = next({ dev, hostname: HOST, port, dir: import.meta.dirname });
  const handle = app.getRequestHandler();
  await app.prepare();

  const server = createServer((req, res) => {
    const verdict = checkRequest({
      method: req.method ?? 'GET',
      host: req.headers.host ?? null,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : null,
    });
    if (!verdict.ok) {
      res.writeHead(verdict.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'FORBIDDEN', message: verdict.reason } }));
      return;
    }
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const match = MEDIA_ROUTE.exec(path);
    if (match !== null) {
      void handleMedia(req, res, match);
      return;
    }
    void handle(req, res);
  });

  server.listen(port, HOST, () => {
    console.log(`ClipMik web ready on http://${HOST}:${port}${dev ? ' (dev)' : ''}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((error: unknown) => {
  console.error('web server failed to start:', error);
  process.exit(1);
});
