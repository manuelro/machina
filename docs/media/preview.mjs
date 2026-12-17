// Local style preview; no recording, model calls, or generated-code execution.
import {createServer} from 'node:http';
import {readFile, stat} from 'node:fs/promises';
import {watch} from 'node:fs';
import {dirname, extname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = dirname(fileURLToPath(import.meta.url));
const clients = new Set();
const types = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript'};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/events') {
    res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache'}); res.write(': connected\n\n');
    clients.add(res); req.on('close', () => clients.delete(res)); return;
  }
  try {
    const file = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/preview.html' : url.pathname));
    if (!file.startsWith(root + sep) || !types[extname(file)] || !(await stat(file)).isFile()) throw new Error('not found');
    res.writeHead(200, {'Content-Type': types[extname(file)], 'Cache-Control': 'no-store'}); res.end(await readFile(file));
  } catch {res.writeHead(404); res.end('Not found');}
});
let timer;
const watcher = watch(root, (_, name) => {
  if (!/\.(css|html|js)$/.test(String(name))) return;
  clearTimeout(timer); timer = setTimeout(() => {for (const res of clients) res.write('data: reload\n\n');}, 100);
});
server.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => console.log(`Demo style preview: http://127.0.0.1:${server.address().port}`));
server.on('error', error => {console.error(error.message); watcher.close(); process.exitCode = 1;});
