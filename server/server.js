'use strict';
// ZealTerm sync server: accounts, E2E-encrypted vault sync, team vaults, live session relay.
// The server never receives plaintext vault data, passwords or session content.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ALLOW_SIGNUP = (process.env.ALLOW_SIGNUP ?? 'true') === 'true';
const SIGNUP_CODE = process.env.SIGNUP_CODE || '';
const MAX_BLOB = 20 * 1024 * 1024;
// Behind Caddy/Nginx/Docker every request arrives from the proxy's address. Without this, rate limits
// become global and one bad actor (or a busy team) locks everyone out.
const TRUST_PROXY = (process.env.TRUST_PROXY ?? 'auto');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------- storage (JSON file, atomic writes) ----------------
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db = { users: {}, tokens: {}, vaults: {}, teams: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch {}
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => { const tmp = DB_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, DB_FILE); }, 100); }
function saveNow() { clearTimeout(saveT); const tmp = DB_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, DB_FILE); }
process.on('SIGTERM', () => { saveNow(); process.exit(0); });
process.on('uncaughtException', (e) => console.error('uncaught', e)); // log, keep serving
process.on('SIGINT', () => { saveNow(); process.exit(0); });

const safeEq = (a, b) => { const x = crypto.createHash('sha256').update(a).digest(), y = crypto.createHash('sha256').update(b).digest(); return crypto.timingSafeEqual(x, y); };
const rid = (n = 16) => crypto.randomBytes(n).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const userByEmail = (email) => Object.values(db.users).find((u) => u.email === String(email).trim().toLowerCase());

const DUMMY_SALT = rid(16);
function hashAuth(authHash, salt) { return crypto.scryptSync(authHash, salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex'); }

// ---------------- rate limiting ----------------
const isPrivate = (ip) => /^(::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|^::1$|^f[cd]/i.test(ip || '');
function clientIp(req) {
  const ra = req.socket.remoteAddress || '';
  const xff = req.headers['x-forwarded-for'];
  const trust = TRUST_PROXY === 'true' || (TRUST_PROXY === 'auto' && isPrivate(ra));
  if (xff && trust) {
    // proxies append the address they saw, so the last entry is the one our proxy added (can't be spoofed)
    const parts = String(xff).split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return ra;
}
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now(); const h = hits.get(key) || { n: 0, t: now };
  if (now - h.t > windowMs) { h.n = 0; h.t = now; }
  h.n++; hits.set(key, h); return h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (now - v.t > 3600e3) hits.delete(k); }, 600e3).unref();

// ---------------- helpers ----------------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
function send(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BLOB) { reject(new HttpError(413, 'Payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
    req.on('error', reject);
  });
}
function auth(req) {
  const m = (req.headers.authorization || '').match(/^Bearer (.+)$/);
  const t = m && db.tokens[sha(m[1])];
  if (!t || t.exp < Date.now()) throw new HttpError(401, 'Not signed in');
  const u = db.users[t.userId]; if (!u) throw new HttpError(401, 'Not signed in');
  return u;
}
function teamFor(user, teamId, ownerOnly = false) {
  const t = db.teams[teamId];
  if (!t || !t.members[user.id]) throw new HttpError(404, 'Team not found');
  if (ownerOnly && t.members[user.id].role !== 'owner') throw new HttpError(403, 'Only the team owner can do that');
  return t;
}
const isBox = (b) => b && typeof b.iv === 'string' && typeof b.ct === 'string';
const isWrap = (w) => w && typeof w.iv === 'string' && typeof w.ct === 'string' && w.eph && typeof w.eph.x === 'string';
const isJwk = (k) => k && k.kty === 'EC' && typeof k.x === 'string' && typeof k.y === 'string';
const publicJwk = (k) => ({ kty: 'EC', crv: k.crv, x: k.x, y: k.y });

// ---------------- routes ----------------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

route('GET', '/api/health', () => ({ ok: true, name: 'zealterm-sync', signup: ALLOW_SIGNUP, signupCode: !!SIGNUP_CODE }));

route('POST', '/api/register', async (req, body) => {
  if (!ALLOW_SIGNUP) throw new HttpError(403, 'Signups are disabled on this server');
  if (SIGNUP_CODE && !safeEq(String(body.signupCode || ''), SIGNUP_CODE)) throw new HttpError(403, 'Invalid signup code');
  if (limited('reg:' + clientIp(req), 10, 3600e3)) throw new HttpError(429, 'Too many attempts');
  const email = String(body.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new HttpError(400, 'Invalid email');
  if (!/^[0-9a-f]{64}$/.test(body.authHash || '')) throw new HttpError(400, 'Bad auth hash');
  if (!isJwk(body.publicKey) || !isBox(body.encPrivateKey)) throw new HttpError(400, 'Missing keys');
  if (userByEmail(email)) throw new HttpError(409, 'Account already exists');
  const salt = rid(16);
  const id = rid(12);
  db.users[id] = { id, email, salt, auth: hashAuth(body.authHash, salt), publicKey: publicJwk(body.publicKey), encPrivateKey: body.encPrivateKey, created: Date.now() };
  save();
  return { ok: true };
});

route('POST', '/api/login', async (req, body) => {
  const ip = clientIp(req);
  if (limited('login:' + ip, 20, 900e3)) throw new HttpError(429, 'Too many attempts, wait 15 minutes');
  const u = userByEmail(body.email || '');
  // always run scrypt so response time doesn't reveal whether the email exists
  const computed = Buffer.from(hashAuth(String(body.authHash || ''), u ? u.salt : DUMMY_SALT), 'hex');
  const ok = !!u && crypto.timingSafeEqual(computed, Buffer.from(u.auth, 'hex'));
  if (!ok) throw new HttpError(401, 'Wrong email or password');
  const token = rid(32);
  db.tokens[sha(token)] = { userId: u.id, exp: Date.now() + 90 * 86400e3 };
  for (const [k, v] of Object.entries(db.tokens)) if (v.exp < Date.now()) delete db.tokens[k];
  save();
  return { token, userId: u.id, email: u.email, publicKey: u.publicKey, encPrivateKey: u.encPrivateKey };
});

route('POST', '/api/logout', async (req) => {
  const m = (req.headers.authorization || '').match(/^Bearer (.+)$/);
  if (m) { delete db.tokens[sha(m[1])]; save(); }
  return { ok: true };
});

route('GET', '/api/vault', async (req) => { const u = auth(req); const v = db.vaults[u.id]; return v ? { version: v.version, blob: v.blob } : { version: 0, blob: null }; });
route('PUT', '/api/vault', async (req, body) => {
  const u = auth(req);
  if (!isBox(body.blob)) throw new HttpError(400, 'Bad blob');
  const cur = db.vaults[u.id] || { version: 0 };
  if (Number(body.baseVersion) !== cur.version) throw new HttpError(409, 'Version conflict');
  db.vaults[u.id] = { version: cur.version + 1, blob: body.blob, updated: Date.now() };
  save();
  return { version: cur.version + 1 };
});

route('GET', '/api/users/key', async (req, _b, url) => {
  auth(req);
  const u = userByEmail(url.searchParams.get('email') || '');
  if (!u) throw new HttpError(404, 'No account with that email on this server');
  return { userId: u.id, email: u.email, publicKey: u.publicKey };
});

function teamView(t, uid) {
  return {
    id: t.id, name: t.name, role: t.members[uid].role, keyVersion: t.keyVersion, wrappedKey: t.members[uid].wrappedKey,
    members: Object.entries(t.members).map(([id, m]) => ({ userId: id, email: db.users[id]?.email || '?', role: m.role, publicKey: db.users[id]?.publicKey })),
  };
}
route('GET', '/api/teams', async (req) => { const u = auth(req); return { teams: Object.values(db.teams).filter((t) => t.members[u.id]).map((t) => teamView(t, u.id)) }; });
route('POST', '/api/teams', async (req, body) => {
  const u = auth(req);
  const name = String(body.name || '').trim().slice(0, 80);
  if (!name || !isWrap(body.wrappedKey)) throw new HttpError(400, 'Name and key required');
  const id = rid(10);
  db.teams[id] = { id, name, keyVersion: 1, members: { [u.id]: { role: 'owner', wrappedKey: body.wrappedKey } }, vault: { version: 0, blob: null }, created: Date.now() };
  save();
  return { team: teamView(db.teams[id], u.id) };
});
route('DELETE', '/api/teams/:id', async (req, _b, _u, p) => { const u = auth(req); teamFor(u, p.id, true); delete db.teams[p.id]; save(); return { ok: true }; });
route('POST', '/api/teams/:id/members', async (req, body, _u, p) => {
  const u = auth(req); const t = teamFor(u, p.id, true);
  if (!db.users[body.userId] || !isWrap(body.wrappedKey)) throw new HttpError(400, 'Unknown user or bad key');
  // a key wrapped before a rotation would give the new member a key that can't open the vault
  if (Number(body.keyVersion) !== t.keyVersion) throw new HttpError(409, 'Team key changed, sync and retry');
  t.members[body.userId] = { role: body.role === 'owner' ? 'owner' : 'member', wrappedKey: body.wrappedKey };
  save(); return { ok: true };
});
route('DELETE', '/api/teams/:id/members/:uid', async (req, _b, _u, p) => {
  const u = auth(req); const t = teamFor(u, p.id, p.uid !== u.id);
  if (t.members[p.uid]?.role === 'owner' && Object.values(t.members).filter((m) => m.role === 'owner').length === 1) throw new HttpError(400, 'Transfer ownership or delete the team instead');
  delete t.members[p.uid]; save(); return { ok: true };
});
// Remove a member and rotate the team key atomically. Every remaining member gets a new wrapped key.
route('POST', '/api/teams/:id/rotate', async (req, body, _u, p) => {
  const u = auth(req); const t = teamFor(u, p.id, true);
  if (!isBox(body.blob) || !body.wraps) throw new HttpError(400, 'Bad rotation payload');
  // without these checks a rotation silently overwrites changes teammates pushed since the owner's last sync
  if (Number(body.baseVersion) !== t.vault.version || Number(body.keyVersion) !== t.keyVersion) throw new HttpError(409, 'Team vault changed, sync and retry');
  if (body.removeUserId && !t.members[body.removeUserId]) throw new HttpError(400, 'Not a member');
  if (body.removeUserId && t.members[body.removeUserId].role === 'owner' && Object.values(t.members).filter((m) => m.role === 'owner').length === 1) throw new HttpError(400, 'Cannot remove the last owner');
  const remaining = Object.keys(t.members).filter((id) => id !== body.removeUserId);
  for (const id of remaining) if (!isWrap(body.wraps[id])) throw new HttpError(400, `Missing key for member ${id}`);
  if (body.removeUserId) delete t.members[body.removeUserId];
  for (const id of remaining) t.members[id].wrappedKey = body.wraps[id];
  t.keyVersion++;
  t.vault = { version: t.vault.version + 1, blob: body.blob };
  save(); return { ok: true, keyVersion: t.keyVersion };
});
route('GET', '/api/teams/:id/vault', async (req, _b, _u, p) => { const u = auth(req); const t = teamFor(u, p.id); return { version: t.vault.version, blob: t.vault.blob }; });
route('PUT', '/api/teams/:id/vault', async (req, body, _u, p) => {
  const u = auth(req); const t = teamFor(u, p.id);
  if (!isBox(body.blob)) throw new HttpError(400, 'Bad blob');
  if (Number(body.baseVersion) !== t.vault.version) throw new HttpError(409, 'Version conflict');
  if (body.keyVersion != null && Number(body.keyVersion) !== t.keyVersion) throw new HttpError(409, 'Team key changed, sync and retry');
  t.vault = { version: t.vault.version + 1, blob: body.blob }; save();
  return { version: t.vault.version };
});

// ---------------- server status for the phone widget ----------------
// The ZealTerm monitor on each server PUTs a small JSON summary here; the Android widget reads it.
// The token is a long random secret generated by the app (no account needed to read/write it).
db.status = db.status || {};
const STATUS_TOKEN = /^[A-Za-z0-9_-]{24,80}$/;
route('PUT', '/api/status/:token', async (req, body, _u, p) => {
  if (!STATUS_TOKEN.test(p.token)) throw new HttpError(400, 'Bad token');
  if (limited('status:' + p.token, 120, 3600e3)) throw new HttpError(429, 'Too many updates');
  const json = JSON.stringify(body);
  if (json.length > 8000) throw new HttpError(413, 'Status too large');
  if (!db.status[p.token] && Object.keys(db.status).length > 5000) throw new HttpError(507, 'Too many status entries');
  db.status[p.token] = { data: body, t: Date.now() };
  save();
  return { ok: true };
});
route('GET', '/api/status/:token', async (_req, _b, _u, p) => {
  const s = STATUS_TOKEN.test(p.token) && db.status[p.token];
  if (!s) throw new HttpError(404, 'No status yet');
  return { ...s.data, receivedAt: s.t };
});

// ---------------- session sharing rooms (in-memory) ----------------
const rooms = new Map(); // roomId -> { hostToken, owner, host: ws, guests: Set<ws>, created }
route('POST', '/api/share', async (req) => {
  const u = auth(req);
  if ([...rooms.values()].filter((r) => r.owner === u.id).length >= 20) throw new HttpError(429, 'Too many open shares');
  const roomId = rid(9), hostToken = rid(24);
  rooms.set(roomId, { hostToken, owner: u.id, host: null, guests: new Set(), created: Date.now() });
  return { roomId, hostToken };
});
setInterval(() => { for (const [id, r] of rooms) if (!r.host && Date.now() - r.created > 600e3) rooms.delete(id); }, 60e3).unref();

// ---------------- server ----------------
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ZealTerm sync server is running.\n'); }
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = url.pathname.match(r.re); if (!m) continue;
    try {
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
      return send(res, 200, await r.fn(req, body, url, m.groups || {}));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      return send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Server error' });
    }
  }
  send(res, 404, { error: 'Not found' });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
wss.on('error', (e) => console.error('ws server error', e.message));
server.on('upgrade', (req, sock, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/ws/share') return sock.destroy();
  const room = rooms.get(url.searchParams.get('room') || '');
  const role = url.searchParams.get('role');
  if (!room) return sock.destroy();
  if (role === 'host' && url.searchParams.get('token') !== room.hostToken) return sock.destroy();
  if (role === 'guest' && room.guests.size >= 25) return sock.destroy();
  wss.handleUpgrade(req, sock, head, (ws) => {
    ws.on('error', () => { try { ws.terminate(); } catch {} });
    const roomId = url.searchParams.get('room');
    if (!rooms.has(roomId)) return ws.close(); // room ended between the check above and the upgrade
    if (role === 'host') {
      if (room.host && room.host.readyState === 1) return ws.close(); // one host per room
      room.host = ws;
      ws.on('message', (m) => { const s = m.toString(); for (const g of room.guests) if (g.readyState === 1) g.send(s); });
      ws.on('close', () => {
        if (room.host !== ws) return;
        for (const g of room.guests) { try { g.send(JSON.stringify({ sys: 'end' })); g.close(); } catch {} }
        rooms.delete(roomId);
      });
    } else {
      room.guests.add(ws);
      const notify = (sys) => room.host?.readyState === 1 && room.host.send(JSON.stringify({ sys, guests: room.guests.size }));
      notify('join');
      ws.on('message', (m) => { if (room.host?.readyState === 1) room.host.send(m.toString()); });
      ws.on('close', () => { room.guests.delete(ws); notify('leave'); });
    }
  });
});

server.listen(PORT, () => console.log(`ZealTerm sync server on :${PORT} (signup ${ALLOW_SIGNUP ? 'open' : 'closed'}${SIGNUP_CODE ? ', code required' : ''})`));
