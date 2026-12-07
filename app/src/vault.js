// Encrypted local vault + data model. Items are per-id with updatedAt (u) for last-write-wins sync merges.
import { pbkdf2Bits, aesKey, encryptJSON, decryptJSON, randomBytes, b64, unb64, uid } from './crypto.js';
import { native } from './transport.js';

export const COLLECTIONS = ['hosts', 'groups', 'keys', 'identities', 'snippets', 'forwards', 'knownHosts'];
export const TEAM_COLLECTIONS = ['hosts', 'groups', 'keys', 'identities', 'snippets', 'forwards'];
const LS_KEY = 'zt.vault.v1';
const ITER = 310000;

export const DEFAULT_SETTINGS = {
  theme: 'zeal-dark', fontSize: 14, fontFamily: 'JetBrains Mono, Menlo, Consolas, monospace', cursorStyle: 'block', cursorBlink: true,
  scrollback: 10000, copyOnSelect: false, bell: false, recordSessions: true, autoLockMin: 15,
  keepalive: 15, autocomplete: true, aiAutocomplete: false, dangerGuard: true,
  ai: { provider: 'anthropic', apiKey: '', model: 'claude-sonnet-5-5', baseUrl: 'https://api.openai.com/v1' },
};

const listeners = new Set();
let key = null;          // AES key for local vault
let meta = null;         // { v, salt, iter } kept in memory so every write pairs the right salt with the right key
let rawKeyB64 = null;    // kept only if "stay unlocked" is enabled
let saveTimer = null;
let writeChain = Promise.resolve(); // serialises vault writes so an older snapshot can never land after a newer one

export const store = {
  data: emptyData(),
  settings: { ...DEFAULT_SETTINGS },
  account: null,         // { server, email, token, userId, encKey, publicJwk, privateJwk, version }
  teams: {},             // teamId -> { id, name, role, key(raw b64), version, data:{...collections}, members }
  unlocked: false,
};

function emptyData() { const d = {}; COLLECTIONS.forEach((c) => (d[c] = {})); return d; }
export function emptyTeamData() { const d = {}; TEAM_COLLECTIONS.forEach((c) => (d[c] = {})); return d; }

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit(what = 'data') { listeners.forEach((f) => f(what)); }

export const hasVault = () => !!localStorage.getItem(LS_KEY);
const readStored = () => JSON.parse(localStorage.getItem(LS_KEY));

export async function createVault(password) {
  const salt = randomBytes(16);
  const k = await aesKey(await pbkdf2Bits(password, salt, ITER), false);
  key = k; meta = { v: 1, salt: b64(salt), iter: ITER };
  store.unlocked = true;
  await persistNow();
}

export async function unlockVault(password) {
  const stored = readStored();
  const bits = await pbkdf2Bits(password, unb64(stored.salt), stored.iter);
  const k = await aesKey(bits, false);
  await loadWith(k, stored);
  rawKeyB64 = b64(bits);
  return true;
}

async function loadWith(k, stored) {
  const obj = stored.box ? await decryptJSON(k, stored.box) : { data: emptyData() };
  key = k; meta = { v: 1, salt: stored.salt, iter: stored.iter };
  store.data = { ...emptyData(), ...(obj.data || {}) };
  store.settings = { ...DEFAULT_SETTINGS, ...(obj.settings || {}), ai: { ...DEFAULT_SETTINGS.ai, ...((obj.settings || {}).ai || {}) } };
  store.account = obj.account || null;
  store.teams = obj.teams || {};
  store.unlocked = true;
}

/** "Stay unlocked on this device": key kept in OS keychain (Electron safeStorage / Android Keystore). */
export async function enableDeviceUnlock(on) {
  let ok = true;
  if (on && rawKeyB64) ok = (await native.call('secureSet', { key: 'vaultKey', value: rawKeyB64 })) !== false;
  else await native.call('secureSet', { key: 'vaultKey', value: null });
  localStorage.setItem('zt.deviceUnlock', on && ok ? '1' : '');
  return ok;
}
export async function tryDeviceUnlock() {
  if (!localStorage.getItem('zt.deviceUnlock') || !hasVault()) return false;
  try {
    const v = await native.call('secureGet', { key: 'vaultKey' });
    if (!v) return false;
    await loadWith(await aesKey(unb64(v), false), readStored());
    rawKeyB64 = v;
    return true;
  } catch { return false; }
}

export async function changeMasterPassword(newPassword) {
  const salt = randomBytes(16);
  const bits = await pbkdf2Bits(newPassword, salt, ITER);
  const k = await aesKey(bits, false);
  // swap key + salt together, then queue a write: earlier queued writes (old key + old salt) finish first
  key = k; meta = { v: 1, salt: b64(salt), iter: ITER }; rawKeyB64 = b64(bits);
  await persistNow();
  if (localStorage.getItem('zt.deviceUnlock')) await enableDeviceUnlock(true);
}

export async function lockVault() {
  if (!store.unlocked) return;
  await flushPersist();           // don't lose edits made in the last 300 ms
  key = null; meta = null; rawKeyB64 = null; store.unlocked = false; store.data = emptyData(); store.teams = {}; store.account = null;
  emit('lock');
}

/** Snapshot the vault *now* (synchronously) and queue the encrypted write behind earlier ones. */
export function persistNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!key || !meta) return writeChain;
  const m = { ...meta };
  const boxP = encryptJSON(key, { data: store.data, settings: store.settings, account: store.account, teams: store.teams }); // serialises synchronously
  writeChain = writeChain.then(() => boxP).then((box) => localStorage.setItem(LS_KEY, JSON.stringify({ ...m, box }))).catch((e) => console.error('vault write failed', e));
  return writeChain;
}
export function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(persistNow, 300); }
export function flushPersist() { return saveTimer ? persistNow() : writeChain; }

export function wipeVault() { localStorage.removeItem(LS_KEY); localStorage.removeItem('zt.deviceUnlock'); native.call('secureSet', { key: 'vaultKey', value: null }).catch(() => {}); location.reload(); }

// ------------- CRUD across personal + team vaults -------------
function target(teamId) { return teamId ? store.teams[teamId]?.data : store.data; }

export function list(coll, { includeDeleted = false } = {}) {
  const out = [];
  for (const it of Object.values(store.data[coll] || {})) if (includeDeleted || !it.del) out.push(it);
  if (TEAM_COLLECTIONS.includes(coll)) {
    for (const t of Object.values(store.teams)) for (const it of Object.values(t.data?.[coll] || {})) if (includeDeleted || !it.del) out.push({ ...it, teamId: t.id });
  }
  return out;
}
export function get(coll, id) {
  if (!id) return null;
  const p = store.data[coll]?.[id]; if (p && !p.del) return p;
  for (const t of Object.values(store.teams)) { const x = t.data?.[coll]?.[id]; if (x && !x.del) return { ...x, teamId: t.id }; }
  return null;
}
export function put(coll, item, teamId = item.teamId) {
  const it = { ...item, id: item.id || uid(), u: Date.now() };
  delete it.teamId;
  const t = target(teamId);
  if (!t) throw new Error('Team vault not available');
  t[coll] = t[coll] || {};
  t[coll][it.id] = it;
  // if it moved between vaults (personal <-> team, or team A -> team B), tombstone every other copy
  const tomb = () => ({ id: it.id, del: true, u: Date.now() });
  const moved = new Set();
  if (teamId && store.data[coll]?.[it.id] && !store.data[coll][it.id].del) { store.data[coll][it.id] = tomb(); moved.add(''); }
  for (const tm of Object.values(store.teams)) {
    if (tm.id === teamId) continue;
    if (tm.data?.[coll]?.[it.id] && !tm.data[coll][it.id].del) { tm.data[coll][it.id] = tomb(); moved.add(tm.id); }
  }
  dirty(teamId);
  for (const t of moved) if (t !== (teamId || '')) dirtyHooks.forEach((f) => f(t || undefined));
  return teamId ? { ...it, teamId } : it;
}
export function remove(coll, id) {
  const it = get(coll, id); if (!it) return;
  const t = target(it.teamId);
  t[coll][id] = { id, del: true, u: Date.now() };
  dirty(it.teamId);
}

let dirtyHooks = [];
export function onDirty(fn) { dirtyHooks.push(fn); }
function dirty(teamId) { persist(); emit('data'); dirtyHooks.forEach((f) => f(teamId)); }

export function saveSettings(patch) { Object.assign(store.settings, patch); persist(); emit('settings'); }

/** Merge remote collection data into local (LWW per item). Returns true if local changed. */
export function mergeData(local, remote, colls) {
  let changed = false;
  for (const c of colls) {
    local[c] = local[c] || {};
    for (const [id, r] of Object.entries(remote?.[c] || {})) {
      const l = local[c][id];
      if (!l || (r.u || 0) > (l.u || 0)) { local[c][id] = r; changed = true; }
    }
  }
  return changed;
}

// ------------- resolution helpers -------------
export function groupChain(groupId) {
  const chain = []; let g = get('groups', groupId); const seen = new Set();
  while (g && !seen.has(g.id)) { chain.unshift(g); seen.add(g.id); g = get('groups', g.parentId); }
  return chain;
}

/** Effective host settings after group inheritance. */
export function effectiveHost(host) {
  const eff = { port: 22, protocol: 'ssh' };
  for (const g of groupChain(host.groupId)) for (const [k, v] of Object.entries(g.defaults || {})) if (v !== '' && v != null) eff[k] = v;
  for (const [k, v] of Object.entries(host)) if (v !== '' && v != null) eff[k] = v;
  return eff;
}

export function knownFor(host, port) {
  return list('knownHosts').filter((k) => k.host === host && Number(k.port) === Number(port)).map((k) => k.fingerprint);
}

/** Build the transport config for a host (credentials + jump chain). */
export function buildConnConfig(host, depth = 0) {
  if (depth > 5) throw new Error('Jump host chain too deep');
  const e = effectiveHost(host);
  const ident = get('identities', e.identityId);
  const keyId = e.keyId || ident?.keyId;
  const k = get('keys', keyId);
  const cfg = {
    host: e.address, port: Number(e.port) || (e.protocol === 'telnet' ? 23 : 22), protocol: e.protocol || 'ssh',
    username: e.username || ident?.username || '', password: e.password || ident?.password || undefined,
    privateKey: k?.privateKey || undefined, passphrase: k?.passphrase || undefined,
    agentForward: !!e.agentForward, useAgent: !!e.useAgent,
    keepalive: Number(store.settings.keepalive) || 15,
    env: Object.fromEntries((e.env || '').split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])),
  };
  cfg.knownFingerprints = knownFor(cfg.host, cfg.port);
  const jumps = [];
  let j = get('hosts', e.jumpId);
  const seen = new Set([host.id]);
  while (j && !seen.has(j.id)) { seen.add(j.id); const jc = buildConnConfig({ ...j, jumpId: '' }, depth + 1); jumps.unshift(jc); j = get('hosts', effectiveHost(j).jumpId); }
  if (jumps.length) cfg.jump = jumps;
  return cfg;
}

export function hostTitle(h) { return h.label || `${h.username ? h.username + '@' : ''}${h.address}`; }

// Encrypt arbitrary data with the vault key (used for session logs in IndexedDB)
export async function vaultEncrypt(obj) { if (!key) throw new Error('Vault locked'); return encryptJSON(key, obj); }
export async function vaultDecrypt(box) { if (!key) throw new Error('Vault locked'); return decryptJSON(key, box); }
