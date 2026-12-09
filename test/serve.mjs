// Tiny static server used by the tests: node test/serve.mjs <folder> <port> [cors]
import { createServer } from 'node:http';
import { existsSync, statSync, createReadStream } from 'node:fs';
import { join, normalize, extname, resolve } from 'node:path';
const [, , folder, port, cors] = process.argv;
const root = resolve(folder);
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' };
createServer(async (req, res) => {
  if (cors === 'slow') await new Promise((r) => setTimeout(r, 900));
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = normalize(join(root, p));
  const hit = [f, join(f, 'index.html')].find((x) => x.startsWith(root) && existsSync(x) && statSync(x).isFile());
  const h = cors ? { 'access-control-allow-origin': '*' } : {};
  if (!hit) { res.writeHead(404, { ...h, 'content-type': 'text/html' }).end('<!doctype html><title>404</title>'); return; }
  res.writeHead(200, { ...h, 'content-type': MIME[extname(hit)] || 'application/octet-stream' });
  createReadStream(hit).pipe(res);
}).listen(Number(port), '127.0.0.1', () => console.log('serving', root, 'on', port));
