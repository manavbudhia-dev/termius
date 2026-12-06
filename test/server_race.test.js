// Server robustness tests: run against a server on :8787
const WebSocket = require('ws');
const assert = require('assert');
const base = 'http://127.0.0.1:8787';
const j = async (r) => ({ status: r.status, body: await r.json() });
const post = (p, body, token, headers = {}) => fetch(base + p, { method: 'POST', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: JSON.stringify(body) }).then(j);
const put = (p, body, token) => fetch(base + p, { method: 'PUT', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(body) }).then(j);
const get = (p, token) => fetch(base + p, { headers: { authorization: 'Bearer ' + token } }).then(j);
const jwk = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' };
const wrap = { eph: jwk, iv: 'i', ct: 'c' };
const box = { iv: 'i', ct: 'c' };
let n = 0;
async function user(ip) {
  const email = `u${Date.now()}${n++}@x.io`, authHash = 'b'.repeat(64);
  const r = await post('/api/register', { email, authHash, publicKey: jwk, encPrivateKey: box }, null, { 'x-forwarded-for': ip || `10.9.${n}.1` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const l = await post('/api/login', { email, authHash }, null, { 'x-forwarded-for': ip || `10.9.${n}.1` });
  return { ...l.body, email };
}

(async () => {
  // 1. oversized / malformed share frame must not kill the server
  const a = await user();
  const { body: { roomId } } = await post('/api/share', {}, a.token);
  await new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:8787/ws/share?room=${roomId}&role=guest`);
    ws.on('open', () => ws.send('x'.repeat(3 * 1024 * 1024)));
    ws.on('error', () => {}); ws.on('close', res);
  });
  assert.equal((await fetch(base + '/api/health')).status, 200);
  console.log('ok server survives oversized WebSocket frame');

  // 2. rate limits are per client IP behind a proxy, not global
  const email = `rl${Date.now()}@x.io`;
  for (let i = 0; i < 25; i++) {
    const r = await post('/api/login', { email, authHash: 'c'.repeat(64) }, null, { 'x-forwarded-for': `203.0.113.${i}` });
    assert.equal(r.status, 401, `distinct client ${i} got ${r.status}`);
  }
  let limitedAt = null;
  for (let i = 0; i < 25; i++) {
    const r = await post('/api/login', { email, authHash: 'c'.repeat(64) }, null, { 'x-forwarded-for': 'spoofed, 198.51.100.7' });
    if (r.status === 429) { limitedAt = i; break; }
  }
  assert.equal(limitedAt, 20);
  console.log('ok login rate limit is per real client (last X-Forwarded-For hop)');

  // 3. team key rotation can't overwrite newer changes; stale-key invites rejected
  const owner = await user(), m1 = await user(), m2 = await user();
  const { body: { team } } = await post('/api/teams', { name: 'T', wrappedKey: wrap }, owner.token);
  assert.equal((await post(`/api/teams/${team.id}/members`, { userId: m1.userId, wrappedKey: wrap, keyVersion: 1 }, owner.token)).status, 200);
  assert.equal((await post(`/api/teams/${team.id}/members`, { userId: m2.userId, wrappedKey: wrap, keyVersion: 1 }, owner.token)).status, 200);
  // member pushes a change (vault v1) that the owner hasn't pulled
  assert.equal((await put(`/api/teams/${team.id}/vault`, { baseVersion: 0, keyVersion: 1, blob: box }, m1.token)).status, 200);
  const stale = await post(`/api/teams/${team.id}/rotate`, { removeUserId: m2.userId, baseVersion: 0, keyVersion: 1, wraps: { [owner.userId]: wrap, [m1.userId]: wrap }, blob: box }, owner.token);
  assert.equal(stale.status, 409, 'stale rotation must be rejected');
  const ok = await post(`/api/teams/${team.id}/rotate`, { removeUserId: m2.userId, baseVersion: 1, keyVersion: 1, wraps: { [owner.userId]: wrap, [m1.userId]: wrap }, blob: box }, owner.token);
  assert.equal(ok.status, 200);
  // old-key push and old-key invite are rejected
  assert.equal((await put(`/api/teams/${team.id}/vault`, { baseVersion: 2, keyVersion: 1, blob: box }, m1.token)).status, 409);
  assert.equal((await post(`/api/teams/${team.id}/members`, { userId: m2.userId, wrappedKey: wrap, keyVersion: 1 }, owner.token)).status, 409);
  assert.equal((await get(`/api/teams/${team.id}/vault`, m2.token)).status, 404, 'removed member locked out');
  console.log('ok rotation/invite version checks');

  // 4. second host connection can't hijack or tear down a live room
  const { body: room } = await post('/api/share', {}, a.token);
  const host1 = new WebSocket(`ws://127.0.0.1:8787/ws/share?room=${room.roomId}&role=host&token=${room.hostToken}`);
  await new Promise((r) => host1.on('open', r));
  const host2 = new WebSocket(`ws://127.0.0.1:8787/ws/share?room=${room.roomId}&role=host&token=${room.hostToken}`);
  await new Promise((r) => { host2.on('close', r); host2.on('error', r); });
  const guest = new WebSocket(`ws://127.0.0.1:8787/ws/share?room=${room.roomId}&role=guest`);
  const got = new Promise((r) => guest.on('message', (m) => r(m.toString())));
  await new Promise((r) => guest.on('open', r));
  host1.send(JSON.stringify({ p: 'frame' }));
  assert.equal(await got, JSON.stringify({ p: 'frame' }));
  host1.close(); guest.close();
  console.log('ok one host per share room');
  console.log('ALL SERVER TESTS PASSED');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
