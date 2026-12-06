// End-to-end encrypted sync + team vaults. The server only ever sees ciphertext.
import { pbkdf2Bits, hkdfBits, hex, aesKey, encryptJSON, decryptJSON, genEcdh, wrapFor, unwrapWith, randomBytes, b64, unb64, jwkFingerprint } from './crypto.js';
import { store, persist, emit, mergeData, COLLECTIONS, TEAM_COLLECTIONS, emptyTeamData, onDirty } from './vault.js';
import { native } from './transport.js';

const KDF_ITER = 600000;
export const syncState = { status: 'off', last: 0, error: '' };
const setStatus = (status, error = '') => { Object.assign(syncState, { status, error }); if (status === 'ok') syncState.last = Date.now(); emit('sync'); };

async function derive(email, password) {
  const master = await pbkdf2Bits(password, email.trim().toLowerCase(), KDF_ITER);
  const authHash = hex(await pbkdf2Bits(master, password, 1));
  const encBits = await hkdfBits(master, 'zealterm-enc');
  return { authHash, encBits };
}

async function req(server, path, { method = 'GET', body, token } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await native.call('http', { url: server.replace(/\/$/, '') + path, method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = r.body ? JSON.parse(r.body) : {}; } catch { j = { error: r.body }; }
  if (r.status >= 400) { const e = new Error(j.error || `Server error ${r.status}`); e.status = r.status; throw e; }
  return j;
}
const api = (path, opts = {}) => req(store.account.server, path, { ...opts, token: store.account.token });

export async function register(server, email, password, signupCode) {
  const { authHash, encBits } = await derive(email, password);
  const encKey = await aesKey(encBits);
  const kp = await genEcdh();
  await req(server, '/api/register', { method: 'POST', body: { email, authHash, publicKey: kp.publicJwk, encPrivateKey: await encryptJSON(encKey, kp.privateJwk), signupCode } });
  return login(server, email, password);
}

export async function login(server, email, password) {
  const { authHash, encBits } = await derive(email, password);
  const r = await req(server, '/api/login', { method: 'POST', body: { email, authHash } });
  const privateJwk = await decryptJSON(await aesKey(encBits), r.encPrivateKey);
  store.account = { server: server.replace(/\/$/, ''), email: r.email, token: r.token, userId: r.userId, encKey: b64(encBits), publicJwk: r.publicKey, privateJwk, version: 0 };
  persist();
  await syncNow();
  return store.account;
}

export async function logout() {
  if (store.account) await api('/api/logout', { method: 'POST' }).catch(() => {});
  store.account = null; store.teams = {}; persist(); setStatus('off'); emit('data');
}

/** Pull, merge (last-write-wins per item), push. Retries on version conflicts. */
async function syncBlob({ getPath, putPath, key, local, colls, versionHolder, extra = {} }) {
  for (let i = 0; i < 4; i++) {
    const remote = await api(getPath);
    let remoteData = null;
    if (remote.blob) { remoteData = (await decryptJSON(key, remote.blob)).data; mergeData(local, remoteData, colls); }
    versionHolder.version = remote.version || 0;
    const needPush = !remoteData || colls.some((c) => Object.entries(local[c] || {}).some(([id, it]) => !remoteData[c]?.[id] || (it.u || 0) > (remoteData[c][id].u || 0)));
    if (!needPush) return false;
    try {
      const r = await api(putPath, { method: 'PUT', body: { ...extra, baseVersion: versionHolder.version, blob: await encryptJSON(key, { data: local }) } });
      versionHolder.version = r.version; return true;
    } catch (e) { if (e.status !== 409) throw e; }
  }
  throw new Error('Sync conflict, try again');
}

let syncing = null, again = false;
/** One sync at a time. Calls made while a sync runs are coalesced into a single follow-up pass. */
export function syncNow() {
  if (!store.account?.token || !store.unlocked) return Promise.resolve();
  if (syncing) { again = true; return syncing; }
  syncing = (async () => {
    do { again = false; await syncOnce(); } while (again && store.account?.token && store.unlocked);
  })().finally(() => { syncing = null; });
  return syncing;
}

async function syncOnce() {
  {
    setStatus('syncing');
    try {
      const encKey = await aesKey(unb64(store.account.encKey));
      await syncBlob({ getPath: '/api/vault', putPath: '/api/vault', key: encKey, local: store.data, colls: COLLECTIONS, versionHolder: store.account });
      await syncTeams();
      persist(); emit('data'); setStatus('ok');
    } catch (e) {
      if (!store.account) return; // signed out / locked mid-sync
      if (e.status === 401) { setStatus('error', 'Signed out — log in again'); store.account.token = null; }
      else setStatus('error', e.message);
    }
  }
}

async function syncTeams() {
  const { teams } = await api('/api/teams');
  const seen = new Set();
  for (const t of teams) {
    seen.add(t.id);
    const raw = await unwrapWith(store.account.privateJwk, t.wrappedKey);
    // Keep local team data across key rotations: it may hold edits not pushed yet, and LWW merge reconciles it.
    const team = store.teams[t.id] || { data: emptyTeamData() };
    Object.assign(team, { id: t.id, name: t.name, role: t.role, members: t.members, keyVersion: t.keyVersion, key: b64(raw) });
    store.teams[t.id] = team;
    await syncBlob({ getPath: `/api/teams/${t.id}/vault`, putPath: `/api/teams/${t.id}/vault`, key: await aesKey(raw), local: team.data, colls: TEAM_COLLECTIONS, versionHolder: team, extra: { keyVersion: t.keyVersion } });
  }
  for (const id of Object.keys(store.teams)) if (!seen.has(id)) delete store.teams[id];
}

export async function createTeam(name) {
  const raw = randomBytes(32);
  const { team } = await api('/api/teams', { method: 'POST', body: { name, wrappedKey: await wrapFor(store.account.publicJwk, raw) } });
  await syncNow();
  return team;
}

export async function lookupUser(email) {
  const u = await api(`/api/users/key?email=${encodeURIComponent(email)}`);
  return { ...u, fingerprint: await jwkFingerprint(u.publicKey) };
}

export async function addMember(teamId, user, role = 'member') {
  for (let i = 0; i < 3; i++) {
    await syncNow(); // make sure we wrap the *current* team key
    const t = store.teams[teamId]; if (!t) throw new Error('Team not found');
    try {
      await api(`/api/teams/${teamId}/members`, { method: 'POST', body: { userId: user.userId, role, keyVersion: t.keyVersion, wrappedKey: await wrapFor(user.publicKey, unb64(t.key)) } });
      break;
    } catch (e) { if (e.status !== 409 || i === 2) throw e; } // key rotated meanwhile: refresh and retry
  }
  await syncNow();
}

/** Removing someone rotates the team key so they can't read future changes. */
export async function removeMember(teamId, userId) {
  for (let i = 0; i < 4; i++) {
    await syncNow(); // pull teammates' latest changes first so the re-encrypted vault doesn't drop them
    const t = store.teams[teamId]; if (!t) throw new Error('Team not found');
    const raw = randomBytes(32);
    const wraps = {};
    for (const m of t.members) if (m.userId !== userId) wraps[m.userId] = await wrapFor(m.publicKey, raw);
    try {
      await api(`/api/teams/${teamId}/rotate`, { method: 'POST', body: { removeUserId: userId, wraps, baseVersion: t.version, keyVersion: t.keyVersion, blob: await encryptJSON(await aesKey(raw), { data: t.data }) } });
      break;
    } catch (e) { if (e.status !== 409 || i === 3) throw e; } // someone pushed in between: re-sync and retry
  }
  await syncNow();
}

export async function deleteTeam(teamId) { await api(`/api/teams/${teamId}`, { method: 'DELETE' }); delete store.teams[teamId]; persist(); emit('data'); }
export async function leaveTeam(teamId) { await api(`/api/teams/${teamId}/members/${store.account.userId}`, { method: 'DELETE' }); delete store.teams[teamId]; persist(); emit('data'); }

export const myFingerprint = () => store.account ? jwkFingerprint(store.account.publicJwk) : null;
export const shareApi = (path, opts) => api(path, opts);

// auto-sync
let t;
onDirty(() => { if (!store.account) return; clearTimeout(t); t = setTimeout(syncNow, 2000); });
setInterval(() => store.account?.token && syncNow(), 60000);
window.addEventListener('focus', () => store.account?.token && syncNow());
