// Session recordings stored encrypted in IndexedDB (local only, never synced).
import { vaultEncrypt, vaultDecrypt } from './vault.js';

let dbp;
function db() {
  dbp = dbp || new Promise((res, rej) => {
    const r = indexedDB.open('zealterm-logs', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('logs', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
const tx = async (mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction('logs', mode); const s = t.objectStore('logs'); const r = fn(s); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); }); };

const active = new Set();
export const flushAllRecorders = () => Promise.all([...active].map((r) => r.flush()));

export class Recorder {
  constructor(meta) {
    this.id = `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`; this.meta = { ...meta, start: Date.now() };
    this.chunks = []; this.size = 0; this.saved = 0; this.chain = Promise.resolve();
    this.timer = setInterval(() => this.flush(), 20000); active.add(this);
  }
  push(d) { if (this.size > 20e6) return; this.chunks.push(d); this.size += d.length; }
  /** Writes are queued so a slower, older snapshot can't overwrite a newer one. Fails quietly while the vault is locked. */
  flush(final = false) {
    if (final) { clearInterval(this.timer); active.delete(this); }
    if (!this.size || this.size === this.saved) return this.chain;
    const size = this.size, end = Date.now();
    const boxP = vaultEncrypt({ data: this.chunks.join('') });
    this.chain = this.chain.then(() => boxP).then((box) => tx('readwrite', (s) => s.put({ id: this.id, ...this.meta, end, size, box }))).then(() => { this.saved = size; }).catch(() => {});
    return this.chain;
  }
}

export async function listLogs() { const all = await tx('readonly', (s) => s.getAll()); return (all || []).map(({ box, ...m }) => m).sort((a, b) => b.start - a.start); }
export async function readLog(id) { const r = await tx('readonly', (s) => s.get(id)); return r ? (await vaultDecrypt(r.box)).data : ''; }
export async function deleteLog(id) { return tx('readwrite', (s) => s.delete(id)); }
export async function clearLogs() { return tx('readwrite', (s) => s.clear()); }
