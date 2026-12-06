import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname } from 'node:path';
import { fetchReaCandles } from './src/rea-data.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
const port = Number(process.env.PORT || 8765);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');

createServer(async (req, res) => {
  const host = req.headers.host;
  if (!host || !new RegExp(`^(localhost|127\\.0\\.0\\.1):${port}$`, 'i').test(host) ||
      (req.headers.origin && req.headers.origin !== `http://${host}`)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET') { res.writeHead(405); res.end('Method not allowed'); return; }
  const url = new URL(req.url, `http://${host}`);
  if (url.pathname === '/api/rea/candles') {
    try {
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit === null ? 5000 : Number(rawLimit);
      const result = await fetchReaCandles(url.searchParams.get('symbol'), url.searchParams.get('interval'), { limit });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error: error.message }));
    }
    return;
  }
  const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (!/^(index\.html|styles\.css|README\.md|src\/[a-z0-9-]+\.js)$/i.test(path)) { res.writeHead(404); res.end('Not found'); return; }
  try {
    const body = await readFile(resolve(root, path));
    res.writeHead(200, { 'Content-Type': types[extname(path)] }); res.end(body);
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Unable to serve file:', error);
    res.writeHead(error.code === 'ENOENT' ? 404 : 500); res.end('File unavailable');
  }
}).listen(port, '127.0.0.1', () => console.log(`Chart: http://127.0.0.1:${port}/`));
