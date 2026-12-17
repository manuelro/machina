import {randomUUID} from 'node:crypto';
import {registerPreview, CONTROL_PATH} from './preview-registry.js';
import {createServer} from 'node:http';
import type {Socket} from 'node:net';
import {createReadStream} from 'node:fs';
import {realpath, stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {extname, join, normalize, resolve, sep} from 'node:path';

// Local inspection server for a successful build's static dist/. Read-only,
// loopback-only, no new dependencies. The served source is model-generated, so
// serving is confined to the dist root and never follows paths outside it.
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

export type Preview = {url: string; close: () => Promise<void>; closed?: Promise<void>};

/** Serve `distRoot` on 127.0.0.1 at an OS-assigned port; resolve once listening. */
export async function createPreviewServer(distRoot: string): Promise<Preview> {
  const root = await realpath(resolve(distRoot));
  if (!(await stat(join(root, 'index.html')).catch(() => undefined))?.isFile()) {
    throw new Error('Built app is unavailable: dist/index.html was not found.');
  }
  const sockets = new Set<Socket>();
  const id = randomUUID(); const token = randomUUID();
  let close: () => Promise<void>;
  let closing: Promise<void> | undefined;
  let unregister: (() => Promise<void>) | undefined;
  let markClosed!: () => void;
  const closed = new Promise<void>(done => {markClosed = done;});
  const server = createServer((request, response) => {
    void (async () => {
      try {
        if (request.url === CONTROL_PATH) {
          if (request.headers.authorization !== `Bearer ${token}`) {response.writeHead(403); response.end(); return;}
          if (request.method !== 'GET' && request.method !== 'POST') {response.writeHead(405); response.end(); return;}
          response.writeHead(200, {'content-type': 'application/json'});
          if (request.method === 'POST') response.once('finish', () => {void close().catch(() => {});});
          response.end(JSON.stringify({id})); return;
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, {allow: 'GET, HEAD'}); response.end('Method not allowed'); return;
        }
        const requestPath = decodeURIComponent((request.url ?? '/').split('?')[0]);
        // normalize collapses '..'; the prefix check is the authoritative guard.
        const candidate = resolve(root, '.' + normalize('/' + requestPath));
        if (candidate !== root && !candidate.startsWith(root + sep)) {
          response.writeHead(403); response.end('Forbidden'); return;
        }
        let file = candidate;
        let info = await stat(file).catch(() => undefined);
        if (info?.isDirectory()) {file = join(file, 'index.html'); info = await stat(file).catch(() => undefined);}
        if (!info?.isFile()) {
          // SPA fallback: extensionless routes fall back to index.html; assets 404.
          if (extname(requestPath)) {response.writeHead(404); response.end('Not found'); return;}
          file = join(root, 'index.html'); info = await stat(file).catch(() => undefined);
          if (!info?.isFile()) {response.writeHead(404); response.end('Not found'); return;}
        }
        file = await realpath(file);
        if (!file.startsWith(root + sep)) {response.writeHead(403); response.end('Forbidden'); return;}
        response.writeHead(200, {'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
          'content-length': info.size, 'cache-control': 'no-store'});
        if (request.method === 'HEAD') {response.end(); return;}
        const stream = createReadStream(file);
        stream.on('error', () => {if (!response.headersSent) response.writeHead(500); response.end();});
        stream.pipe(response);
      } catch {if (!response.headersSent) response.writeHead(500); response.end();}
    })();
  });
  server.on('connection', socket => {sockets.add(socket); socket.on('close', () => sockets.delete(socket));});
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  // The listener must not keep the process alive on its own; close() reclaims it.
  server.unref();
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  close = () => {
    if (closing) return closing;
    closing = (async () => {
      await new Promise<void>(done => {
        for (const socket of sockets) socket.destroy();
        server.close(() => done());
      });
      try {await unregister?.();} finally {markClosed();}
    })();
    return closing;
  };
  try {unregister = await registerPreview({id, token, port, root, pid: process.pid, started: new Date().toISOString()});}
  catch (error) {await close(); throw error;}
  return {url: `http://127.0.0.1:${port}`, close, closed};
}

/** Best-effort open in the default browser; never throws on a headless session. */
export function openBrowser(url: string): void {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    const child = spawn(command, args as string[], {stdio: 'ignore', detached: true});
    child.on('error', () => {}); child.unref();
  } catch { /* no GUI / opener unavailable: the printed URL still works */ }
}
