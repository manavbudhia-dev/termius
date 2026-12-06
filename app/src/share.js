// Real-time terminal session sharing. Content is end-to-end encrypted with a key that only
// travels inside the invite code; the server relays opaque frames.
import { store } from './vault.js';
import { shareApi } from './sync.js';
import { aesKey, encryptBytes, decryptBytes, randomBytes, b64, unb64, b64url, unb64url, enc, dec } from './crypto.js';

const wsUrl = (server) => server.replace(/^http/, 'ws').replace(/\/$/, '');

async function seal(key, obj) { return b64(await encryptBytes(key, enc.encode(JSON.stringify(obj)))); }
async function open(key, s) { return JSON.parse(dec.decode(await decryptBytes(key, unb64(s)))); }

/** Encrypt/decrypt run concurrently, but frames must be sent and applied in order (keystrokes, output). */
class Ordered {
  constructor() { this.chain = Promise.resolve(); }
  run(promiseOfValue, apply) { this.chain = this.chain.then(() => promiseOfValue).then(apply).catch(() => {}); return this.chain; }
}

export class ShareHost {
  constructor(session, { allowInput = false } = {}) { this.session = session; this.allowInput = allowInput; this.guests = 0; this.onChange = () => {}; this.out = new Ordered(); this.inq = new Ordered(); }
  async start() {
    if (!store.account?.token) throw new Error('Sign in to a sync server (Teams & Sync) to share sessions');
    const { roomId, hostToken } = await shareApi('/api/share', { method: 'POST' });
    const raw = randomBytes(32);
    this.key = await aesKey(raw);
    this.code = `zt1.${b64url(enc.encode(store.account.server))}.${roomId}.${b64url(raw)}`;
    this.ws = new WebSocket(`${wsUrl(store.account.server)}/ws/share?room=${roomId}&role=host&token=${hostToken}`);
    this.ws.onmessage = (m) => {
      let msg; try { msg = JSON.parse(m.data); } catch { return; }
      if (msg.sys === 'join' || msg.sys === 'leave') { this.guests = msg.guests; this.onChange(); if (msg.sys === 'join') this.snapshot(); return; }
      if (msg.p) this.inq.run(open(this.key, msg.p), (x) => { if (x.t === 'in' && this.allowInput && this.active) this.session.send(x.d); });
    };
    this.ws.onclose = () => { this.active = false; this.onChange(); };
    this.off = this.session.on('output', (d) => this.send({ t: 'out', d }));
    this.offResize = this.session.term.onResize(({ cols, rows }) => this.send({ t: 'size', cols, rows }));
    this.active = true;
    return this.code;
  }
  send(obj) {
    if (this.ws?.readyState !== 1) return;
    this.out.run(seal(this.key, obj), (p) => { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ p })); });
  }
  snapshot() { this.send({ t: 'snap', d: this.session.ring.slice(-48000), cols: this.session.term.cols, rows: this.session.term.rows, title: this.session.title, input: this.allowInput }); }
  setAllowInput(v) { this.allowInput = v; this.send({ t: 'perm', input: v }); }
  stop() { this.off?.(); this.offResize?.dispose(); try { this.ws?.close(); } catch {} this.active = false; this.session.share = null; this.onChange(); }
}

export function parseCode(code) {
  const m = code.trim().match(/^zt1\.([\w-]+)\.([\w-]+)\.([\w-]+)$/);
  if (!m) throw new Error('Invalid share code');
  return { server: dec.decode(unb64url(m[1])), roomId: m[2], raw: unb64url(m[3]) };
}

/** Backend for a TermSession that views someone else's shared session. */
export class GuestBackend {
  constructor(code) { this.info = parseCode(code); this.canInput = false; this.out = new Ordered(); this.inq = new Ordered(); }
  async attach(session) {
    this.session = session;
    session.fixedSize = true;
    this.key = await aesKey(this.info.raw);
    this.ws = new WebSocket(`${wsUrl(this.info.server)}/ws/share?room=${this.info.roomId}&role=guest`);
    this.ws.onmessage = (m) => {
      let msg; try { msg = JSON.parse(m.data); } catch { return; }
      if (msg.sys === 'end') { this.inq.run(null, () => { session.term.write('\r\n\x1b[90m[host ended the shared session]\x1b[0m\r\n'); session.setState('closed', 'Host ended sharing'); }); return; }
      if (!msg.p) return;
      this.inq.run(open(this.key, msg.p), (x) => this.apply(x));
    };
    this.ws.onerror = () => session.setState('error', 'Could not reach the share server');
    this.ws.onclose = () => { if (session.state === 'connected') session.setState('closed', 'Disconnected'); };
  }
  apply(x) {
    const session = this.session;
    {
      if (x.t === 'snap') { session.term.reset(); session.term.resize(x.cols, x.rows); session.receive(x.d); this.canInput = x.input; session.el.classList.toggle('readonly', !x.input); }
      else if (x.t === 'out') session.receive(x.d);
      else if (x.t === 'size') session.term.resize(x.cols, x.rows);
      else if (x.t === 'perm') { this.canInput = x.input; session.el.classList.toggle('readonly', !x.input); }
    }
  }
  write(d) {
    if (!this.canInput || this.ws?.readyState !== 1) return;
    this.out.run(seal(this.key, { t: 'in', d }), (p) => { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ p })); });
  }
  close() { try { this.ws?.close(); } catch {} }
}
