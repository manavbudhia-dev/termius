'use strict';
// Dev bridge: serves app/dist and exposes the SSH core over WebSocket so the UI can be
// tested in a normal browser. Bind to localhost only. Not used in production builds.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { SshCore } = require('../core/ssh-core');

const PORT = Number(process.env.PORT || 5173);
const root = path.join(__dirname, '..', 'app', 'dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(root, path.normalize(p));
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

// Only our own page may drive the bridge. Without this, any website open in the browser could connect to
// ws://127.0.0.1:5173/bridge and run SSH commands or delete local files.
const allowedOrigins = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
const wss = new WebSocketServer({ server, path: '/bridge', verifyClient: ({ origin }) => allowedOrigins.has(origin) });
const memSecure = {};
wss.on('connection', (ws) => {
  ws.on('error', () => {});
  const core = new SshCore();
  core.on('event', (ev) => ws.readyState === 1 && ws.send(JSON.stringify({ ev })));
  ws.on('message', async (raw) => {
    const { id, method, args } = JSON.parse(raw);
    try {
      let result;
      if (method === 'secureSet') { memSecure[args[0].key] = args[0].value; result = true; }
      else if (method === 'secureGet') result = memSecure[args[0].key] ?? null;
      else if (method === 'pickFiles' || method === 'pickFolder') result = method === 'pickFiles' ? [] : '/tmp';
      else if (typeof core[method] === 'function' && !method.startsWith('_')) result = await core[method](...(args || []));
      else throw Object.assign(new Error('Unknown method ' + method), { code: 'NO_METHOD' });
      ws.send(JSON.stringify({ id, ok: true, result }));
    } catch (e) {
      ws.send(JSON.stringify({ id, ok: false, error: { message: e.message, code: e.code, fingerprint: e.fingerprint, keyType: e.keyType, host: e.host, port: e.port } }));
    }
  });
  ws.on('close', () => core.closeAll());
});

server.listen(PORT, '127.0.0.1', () => console.log(`ZealTerm dev bridge on http://127.0.0.1:${PORT}`));
