import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { ZodError } from 'zod';
import { type GuiContext, importApi } from './import-api.ts';

const PAGE_DIR = join(import.meta.dirname, 'page');
const PAGE_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/import.js': { file: 'import.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};
const MAX_BODY_BYTES = 32 * 1024 * 1024;

const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Refuse what another website could send through the browser. There is no
 * login, so this and listening on 127.0.0.1 only are what protects the budget.
 */
function assertFromThisPage(request: IncomingMessage, port: number): void {
  const { host, origin } = request.headers;
  // A website whose name was pointed at 127.0.0.1 still sends its own name.
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
    throw new HttpError(403, 'Unknown host');
  }
  if (request.method === 'POST' && origin !== `http://${host}`) {
    throw new HttpError(403, 'Not from this page');
  }
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type'] !== 'application/json') {
    throw new HttpError(415, 'Expected JSON');
  }
  // Browsers always send the length of what fetch() posts.
  const length = Number(request.headers['content-length']);
  if (!(length <= MAX_BODY_BYTES)) {
    throw new HttpError(413, 'These files are too large');
  }
  try {
    return await json(request);
  } catch {
    throw new HttpError(400, 'Expected JSON');
  }
}

/** The local web page for the monthly workflow. */
export function createGui(context: GuiContext): Server {
  const api: Record<string, (body: unknown) => Promise<unknown>> = importApi(context);

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    assertFromThisPage(request, (server.address() as AddressInfo).port);
    const path = request.url ?? '';
    const page = Object.hasOwn(PAGE_FILES, path) ? PAGE_FILES[path] : undefined;
    if (request.method === 'GET' && page) {
      const content = await readFile(join(PAGE_DIR, page.file));
      response.writeHead(200, { ...HEADERS, 'Content-Type': page.type }).end(content);
      return;
    }
    const name = path.replace(/^\/api\//, '');
    if (request.method !== 'POST' || name === path || !Object.hasOwn(api, name)) {
      throw new HttpError(404, 'Not found');
    }
    send(response, 200, await api[name]?.(await readBody(request)));
  }

  const server = createServer((request, response) => {
    answer(request, response).catch((error: Error) => {
      const status =
        error instanceof HttpError ? error.status : error instanceof ZodError ? 400 : 500;
      send(response, status, { error: error.message });
    });
  });
  return server;
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response
    .writeHead(status, { ...HEADERS, 'Content-Type': 'application/json' })
    .end(JSON.stringify(body));
}
