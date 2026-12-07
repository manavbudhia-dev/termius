'use strict';
// ZealTerm SSH core: runs in Node (Electron main process or dev bridge).
// Every method is async and JSON-serialisable so it can sit behind IPC / WebSocket RPC.
const { Client } = require('ssh2');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { StringDecoder } = require('string_decoder');
const { TelnetConn } = require('./telnet');

let seq = 0;
const nextId = (p) => `${p}${Date.now().toString(36)}${(++seq).toString(36)}`;

const WIN_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
/** A file name from a remote server that is safe to create inside a local folder. */
function safeLocalName(n) {
  if (!n || n === '.' || n === '..' || /[\\/\x00]/.test(n)) return false;
  if (process.platform === 'win32' && (/[:*?"<>|]/.test(n) || WIN_RESERVED.test(n) || /[. ]$/.test(n))) return false;
  return true;
}

function fingerprint(keyBuf) {
  return 'SHA256:' + crypto.createHash('sha256').update(keyBuf).digest('base64').replace(/=+$/, '');
}

function hostKeyType(keyBuf) {
  try { const len = keyBuf.readUInt32BE(0); return keyBuf.slice(4, 4 + len).toString(); } catch { return 'unknown'; }
}

function defaultAgent() {
  if (process.platform === 'win32') {
    // Prefer Windows OpenSSH agent if its pipe exists, otherwise Pageant
    return '\\\\.\\pipe\\openssh-ssh-agent';
  }
  return process.env.SSH_AUTH_SOCK;
}

class CoreError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

class SshCore extends EventEmitter {
  constructor() {
    super();
    this.conns = new Map();     // connId -> { client, cfg, chain: [clients] }
    this.shells = new Map();    // sid -> { stream, connId }
    this.forwards = new Map();  // fwdId -> { stop(), info }
  }

  // ---------- connections ----------
  async _connectOne(cfg, sock) {
    const client = new Client();
    let seenFp = null, seenType = null;
    const known = (cfg.knownFingerprints || []);
    const opts = {
      host: cfg.host, port: Number(cfg.port) || 22, username: cfg.username,
      readyTimeout: 20000, keepaliveInterval: (cfg.keepalive ?? 15) * 1000, keepaliveCountMax: 4,
      tryKeyboard: true,
      hostVerifier: (key) => {
        seenFp = fingerprint(key); seenType = hostKeyType(key);
        if (cfg.acceptFingerprint && cfg.acceptFingerprint === seenFp) return true;
        return known.includes(seenFp);
      },
    };
    if (sock) opts.sock = sock;
    if (cfg.password) opts.password = cfg.password;
    if (cfg.privateKey) { opts.privateKey = cfg.privateKey; if (cfg.passphrase) opts.passphrase = cfg.passphrase; }
    if (cfg.useAgent || cfg.agentForward) {
      const a = cfg.agentPath || defaultAgent();
      if (a) { opts.agent = a; opts.agentForward = !!cfg.agentForward; }
    }
    return new Promise((resolve, reject) => {
      let done = false;
      client.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => {
        finish(prompts.map(() => cfg.password || ''));
      });
      client.once('ready', () => { done = true; client._fp = seenFp; resolve({ client, fingerprint: seenFp, keyType: seenType }); });
      client.on('error', (err) => {
        if (done) return; // after 'ready', errors are followed by 'close', which tears the connection down
        done = true;
        if (seenFp && /verification failed|Host denied/i.test(err.message)) {
          const code = known.length ? 'HOSTKEY_MISMATCH' : 'HOSTKEY_UNKNOWN';
          return reject(new CoreError(code, code === 'HOSTKEY_MISMATCH'
            ? `Host key for ${cfg.host} changed!` : `Unknown host key for ${cfg.host}`,
            { fingerprint: seenFp, keyType: seenType, host: cfg.host, port: Number(cfg.port) || 22 }));
        }
        if (/authentication methods failed/i.test(err.message)) return reject(new CoreError('AUTH_FAILED', `Authentication failed for ${cfg.username}@${cfg.host}`));
        reject(new CoreError(err.code || 'CONNECT_FAILED', err.message));
      });
      try { client.connect(opts); } catch (e) { reject(new CoreError('CONNECT_FAILED', e.message)); }
    });
  }

  /** cfg: {host,port,username,password,privateKey,passphrase,agentForward,useAgent,knownFingerprints,acceptFingerprint,
   *        jump:[cfg...], protocol:'ssh'|'telnet', env:{} } */
  async openConn(cfg) {
    const connId = nextId('c');
    if (cfg.protocol === 'telnet') {
      const t = new TelnetConn(cfg.host, Number(cfg.port) || 23);
      await t.connect();
      this.conns.set(connId, { telnet: t, cfg, chain: [] });
      return { connId, fingerprint: null };
    }
    const chain = [];
    let sock = null;
    try {
      const hops = cfg.jump || [];
      for (let i = 0; i < hops.length; i++) {
        const hop = hops[i];
        const { client } = await this._connectOne(hop, sock);
        chain.push(client);
        sock = null;
        const nxt = i + 1 < hops.length ? hops[i + 1] : cfg;
        sock = await new Promise((res, rej) => client.forwardOut('127.0.0.1', 0, nxt.host, Number(nxt.port) || 22, (e, s) => e ? rej(new CoreError('JUMP_FAILED', `Jump via ${hop.host} failed: ${e.message}`)) : res(s)));
      }
      const { client, fingerprint: fp, keyType } = await this._connectOne(cfg, sock);
      this.conns.set(connId, { client, cfg, chain });
      client.on('close', () => this._connClosed(connId));
      return { connId, fingerprint: fp, keyType };
    } catch (e) {
      chain.forEach((c) => c.end());
      throw e;
    }
  }

  _connClosed(connId) {
    const c = this.conns.get(connId);
    if (!c) return;
    this.conns.delete(connId);
    c.chain.forEach((x) => { try { x.end(); } catch {} });
    for (const [sid, s] of this.shells) if (s.connId === connId) { this.shells.delete(sid); this.emit('event', { type: 'close', sid }); }
    for (const [fid, f] of this.forwards) if (f.connId === connId) { try { f.stop(); } catch {} this.forwards.delete(fid); this.emit('event', { type: 'forward-stopped', fwdId: fid }); }
    this.emit('event', { type: 'conn-closed', connId });
  }

  _conn(connId) {
    const c = this.conns.get(connId);
    if (!c) throw new CoreError('NO_CONN', 'Connection is closed');
    return c;
  }

  async closeConn(connId) {
    const c = this.conns.get(connId);
    if (!c) return true;
    if (c.telnet) { c.telnet.end(); this._connClosed(connId); return true; }
    c.client.end();
    this._connClosed(connId);
    return true;
  }

  // ---------- shell ----------
  async shell(connId, { cols = 80, rows = 24, term = 'xterm-256color', env } = {}) {
    const c = this._conn(connId);
    const sid = nextId('s');
    if (c.telnet) {
      c.telnet.on('data', (d) => this.emit('event', { type: 'data', sid, data: d }));
      c.telnet.on('close', () => { this.shells.delete(sid); this.emit('event', { type: 'close', sid }); this._connClosed(connId); });
      c.telnet.resize(cols, rows);
      this.shells.set(sid, { telnet: c.telnet, connId });
      return { sid };
    }
    const stream = await new Promise((res, rej) => {
      const ptyOpts = { term, cols, rows };
      const opts = env && Object.keys(env).length ? { env } : {};
      c.client.shell(ptyOpts, opts, (e, s) => e ? rej(new CoreError('SHELL_FAILED', e.message)) : res(s));
    });
    const dec = new StringDecoder('utf8');
    const decErr = new StringDecoder('utf8');
    stream.on('data', (d) => this.emit('event', { type: 'data', sid, data: dec.write(d) }));
    stream.stderr.on('data', (d) => this.emit('event', { type: 'data', sid, data: decErr.write(d) }));
    stream.on('error', () => {}); stream.stderr.on('error', () => {});
    stream.on('close', () => { this.shells.delete(sid); this.emit('event', { type: 'close', sid }); });
    this.shells.set(sid, { stream, connId });
    return { sid };
  }

  async write(sid, data) {
    const s = this.shells.get(sid);
    if (!s) return false;
    if (s.telnet) s.telnet.write(data); else s.stream.write(data);
    return true;
  }

  async resize(sid, cols, rows) {
    const s = this.shells.get(sid);
    if (!s) return false;
    if (s.telnet) s.telnet.resize(cols, rows); else s.stream.setWindow(rows, cols, 0, 0);
    return true;
  }

  async closeShell(sid) {
    const s = this.shells.get(sid);
    if (!s) return true;
    if (s.telnet) s.telnet.end(); else s.stream.end();
    return true;
  }

  // ---------- exec ----------
  async exec(connId, command, { timeout = 120000 } = {}) {
    const c = this._conn(connId);
    return new Promise((resolve, reject) => {
      c.client.exec(command, (e, stream) => {
        if (e) return reject(new CoreError('EXEC_FAILED', e.message));
        let out = '', err = '', code = null;
        const t = setTimeout(() => { try { stream.close(); } catch {} resolve({ code: -1, stdout: out, stderr: err + '\n[timed out]' }); }, timeout);
        stream.on('data', (d) => { out += d.toString(); if (out.length > 2e6) out = out.slice(-2e6); });
        stream.stderr.on('data', (d) => { err += d.toString(); });
        stream.on('exit', (cd) => { code = cd; });
        stream.on('error', () => {}); stream.stderr.on('error', () => {});
        stream.on('close', () => { clearTimeout(t); resolve({ code, stdout: out, stderr: err }); });
      });
    });
  }

  // ---------- SFTP ----------
  async _sftp(connId) {
    const c = this._conn(connId);
    if (c.sftp) return c.sftp;
    // two SFTP calls arriving together must not open two subsystems
    if (!c.sftpPending) c.sftpPending = new Promise((res, rej) => c.client.sftp((e, s) => e ? rej(new CoreError('SFTP_FAILED', e.message)) : res(s))).finally(() => { c.sftpPending = null; });
    c.sftp = await c.sftpPending;
    c.sftp.on('close', () => { c.sftp = null; });
    c.sftp.on('error', () => { c.sftp = null; });
    return c.sftp;
  }

  async sftpRealpath(connId, p = '.') {
    const s = await this._sftp(connId);
    return new Promise((res, rej) => s.realpath(p, (e, r) => e ? rej(new CoreError('SFTP', e.message)) : res(r)));
  }

  async sftpList(connId, dir) {
    const s = await this._sftp(connId);
    const list = await new Promise((res, rej) => s.readdir(dir, (e, l) => e ? rej(new CoreError('SFTP', `${dir}: ${e.message}`)) : res(l)));
    return list.map((f) => {
      const mode = f.attrs.mode;
      const type = (mode & 0o170000);
      return {
        name: f.filename, size: f.attrs.size, mtime: f.attrs.mtime * 1000, mode: mode & 0o7777,
        isDir: type === 0o040000, isLink: type === 0o120000, longname: f.longname,
      };
    }).sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name));
  }

  async sftpStat(connId, p) {
    const s = await this._sftp(connId);
    return new Promise((res, rej) => s.stat(p, (e, st) => e ? rej(new CoreError('SFTP', e.message)) : res({ size: st.size, mode: st.mode & 0o7777, isDir: st.isDirectory(), mtime: st.mtime * 1000 })));
  }

  async _sftpSimple(connId, op, ...args) {
    const s = await this._sftp(connId);
    return new Promise((res, rej) => s[op](...args, (e) => e ? rej(new CoreError('SFTP', `${op}: ${e.message}`)) : res(true)));
  }
  sftpMkdir(connId, p) { return this._sftpSimple(connId, 'mkdir', p); }
  sftpRmdir(connId, p) { return this._sftpSimple(connId, 'rmdir', p); }
  sftpUnlink(connId, p) { return this._sftpSimple(connId, 'unlink', p); }
  sftpRename(connId, a, b) { return this._sftpSimple(connId, 'rename', a, b); }
  sftpChmod(connId, p, mode) { return this._sftpSimple(connId, 'chmod', p, Number(mode)); }

  async sftpRemoveRecursive(connId, p) {
    const st = await this.sftpStat(connId, p);
    if (!st.isDir) return this.sftpUnlink(connId, p);
    for (const f of await this.sftpList(connId, p)) {
      const child = path.posix.join(p, f.name);
      if (f.isDir && !f.isLink) await this.sftpRemoveRecursive(connId, child); else await this.sftpUnlink(connId, child);
    }
    return this.sftpRmdir(connId, p);
  }

  async sftpReadFile(connId, p, { maxBytes = 5 * 1024 * 1024 } = {}) {
    const s = await this._sftp(connId);
    const st = await this.sftpStat(connId, p);
    if (st.size > maxBytes) throw new CoreError('TOO_LARGE', `File is ${st.size} bytes (limit ${maxBytes})`);
    return new Promise((res, rej) => s.readFile(p, (e, buf) => e ? rej(new CoreError('SFTP', e.message)) : res(buf.toString('base64'))));
  }

  async sftpWriteFile(connId, p, b64, { append = false } = {}) {
    const s = await this._sftp(connId);
    const buf = Buffer.from(b64, 'base64');
    return new Promise((res, rej) => s.writeFile(p, buf, { flag: append ? 'a' : 'w' }, (e) => e ? rej(new CoreError('SFTP', e.message)) : res(true)));
  }

  // desktop-side transfers with progress
  async sftpDownload(connId, remote, local, transferId) {
    if (!safeLocalName(path.basename(local))) throw new CoreError('BAD_NAME', `Refusing unsafe file name: ${path.basename(local)}`);
    const s = await this._sftp(connId);
    const st = await this.sftpStat(connId, remote);
    if (st.isDir) {
      fs.mkdirSync(local, { recursive: true });
      for (const f of await this.sftpList(connId, remote)) {
        if (f.isLink) continue;
        // a malicious server can send names like "..\\..\\x" (Windows) to write outside the chosen folder
        if (!safeLocalName(f.name)) { this.emit('event', { type: 'transfer', transferId, file: f.name, error: 'skipped unsafe name' }); continue; }
        await this.sftpDownload(connId, path.posix.join(remote, f.name), path.join(local, f.name), transferId);
      }
      return true;
    }
    return new Promise((res, rej) => s.fastGet(remote, local, {
      step: (done, _c, total) => this.emit('event', { type: 'transfer', transferId, file: remote, done, total }),
    }, (e) => e ? rej(new CoreError('SFTP', e.message)) : (this.emit('event', { type: 'transfer', transferId, file: remote, done: st.size, total: st.size, finished: true }), res(true))));
  }

  async sftpUpload(connId, local, remote, transferId) {
    const s = await this._sftp(connId);
    const st = fs.statSync(local);
    if (st.isDirectory()) {
      try { await this.sftpMkdir(connId, remote); } catch {}
      for (const name of fs.readdirSync(local)) await this.sftpUpload(connId, path.join(local, name), path.posix.join(remote, name), transferId);
      return true;
    }
    return new Promise((res, rej) => s.fastPut(local, remote, {
      step: (done, _c, total) => this.emit('event', { type: 'transfer', transferId, file: local, done, total }),
    }, (e) => e ? rej(new CoreError('SFTP', e.message)) : (this.emit('event', { type: 'transfer', transferId, file: local, done: st.size, total: st.size, finished: true }), res(true))));
  }

  // ---------- local filesystem (desktop dual-pane SFTP) ----------
  async localHome() { return os.homedir(); }
  async localList(dir) {
    const out = [];
    for (const name of fs.readdirSync(dir)) {
      try {
        const st = fs.lstatSync(path.join(dir, name));
        out.push({ name, size: st.size, mtime: st.mtimeMs, mode: st.mode & 0o7777, isDir: st.isDirectory(), isLink: st.isSymbolicLink() });
      } catch {}
    }
    return out.sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name));
  }
  async localJoin(...p) { return path.join(...p); }
  async localParent(p) { return path.dirname(p); }
  async localMkdir(p) { fs.mkdirSync(p, { recursive: true }); return true; }
  async localRemove(p) { fs.rmSync(p, { recursive: true, force: true }); return true; }
  async localRename(a, b) { fs.renameSync(a, b); return true; }
  async readSshConfig() {
    const f = path.join(os.homedir(), '.ssh', 'config');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  }
  async readLocalFile(p) { return fs.readFileSync(p.replace(/^~/, os.homedir())).toString('utf8'); }

  // ---------- port forwarding ----------
  /** rule: {type:'L'|'R'|'D', bindHost, bindPort, destHost, destPort} */
  async forwardStart(connId, rule) {
    const c = this._conn(connId);
    const fwdId = nextId('f');
    const bindHost = rule.bindHost || '127.0.0.1';
    const bindPort = Number(rule.bindPort);
    const emitErr = (msg) => this.emit('event', { type: 'forward-error', fwdId, message: msg });

    if (rule.type === 'L' || rule.type === 'D') {
      const server = net.createServer((sock) => {
        if (rule.type === 'L') {
          c.client.forwardOut(sock.remoteAddress || '127.0.0.1', sock.remotePort || 0, rule.destHost, Number(rule.destPort), (e, stream) => {
            if (e) { emitErr(e.message); return sock.destroy(); }
            sock.pipe(stream).pipe(sock);
            stream.on('error', () => sock.destroy()); sock.on('error', () => stream.end());
          });
        } else {
          socks5(sock, (host, port, cb) => c.client.forwardOut('127.0.0.1', 0, host, port, cb), emitErr);
        }
      });
      await new Promise((res, rej) => { server.once('error', (e) => rej(new CoreError('BIND_FAILED', e.message))); server.listen(bindPort, bindHost, res); });
      server.on('error', (e) => emitErr(e.message));
      const actualPort = server.address().port;
      this.forwards.set(fwdId, { connId, info: { ...rule, bindPort: actualPort }, stop: () => server.close() });
      return { fwdId, bindPort: actualPort };
    }
    if (rule.type === 'R') {
      const remoteBind = rule.bindHost || '127.0.0.1';
      const actualPort = await new Promise((res, rej) => c.client.forwardIn(remoteBind, bindPort, (e, p) => e ? rej(new CoreError('BIND_FAILED', e.message)) : res(p || bindPort)));
      const onTcp = (info, accept) => {
        if (info.destPort !== actualPort) return;
        const stream = accept();
        const sock = net.connect(Number(rule.destPort), rule.destHost || '127.0.0.1');
        sock.on('error', () => stream.end()); stream.on('error', () => sock.destroy());
        stream.pipe(sock).pipe(stream);
      };
      c.client.on('tcp connection', onTcp);
      this.forwards.set(fwdId, {
        connId, info: { ...rule, bindPort: actualPort },
        stop: () => { c.client.removeListener('tcp connection', onTcp); try { c.client.unforwardIn(remoteBind, actualPort, () => {}); } catch {} },
      });
      return { fwdId, bindPort: actualPort };
    }
    throw new CoreError('BAD_RULE', 'Unknown forward type');
  }

  async forwardStop(fwdId) {
    const f = this.forwards.get(fwdId);
    if (f) { try { f.stop(); } catch {} this.forwards.delete(fwdId); }
    return true;
  }

  async listForwards() {
    return [...this.forwards.entries()].map(([fwdId, f]) => ({ fwdId, connId: f.connId, ...f.info }));
  }

  // ---------- misc ----------
  async http({ url, method = 'GET', headers = {}, body }) {
    const r = await fetch(url, { method, headers, body });
    return { status: r.status, body: await r.text() };
  }

  // ---------- connection doctor ----------
  async resolveHost({ host }) {
    const dns = require('dns').promises;
    try { const r = await dns.lookup(host, { all: true }); return { ok: true, addresses: r.map((x) => x.address) }; }
    catch (e) { return { ok: false, error: e.code || e.message }; }
  }
  /** TCP reachability: 'open' (and the banner if any), 'refused', 'timeout' or another error code. */
  async probeTcp({ host, port, timeoutMs = 6000 }) {
    return new Promise((resolve) => {
      const t0 = Date.now(); let done = false, banner = '';
      const sock = net.connect({ host, port: Number(port) });
      const finish = (r) => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); resolve({ ...r, ms: Date.now() - t0 }); };
      const timer = setTimeout(() => finish({ state: banner ? 'open' : (sock.connecting ? 'timeout' : 'open'), banner }), timeoutMs);
      sock.on('connect', () => { setTimeout(() => finish({ state: 'open', banner }), 1500); });
      sock.on('data', (d) => { banner += d.toString(); if (banner.includes('\n')) finish({ state: 'open', banner: banner.trim().slice(0, 200) }); });
      sock.on('error', (e) => finish({ state: e.code === 'ECONNREFUSED' ? 'refused' : (e.code === 'ETIMEDOUT' ? 'timeout' : 'error'), error: e.code || e.message }));
    });
  }

  async platform() { return { os: process.platform, kind: 'desktop', features: ['localfs', 'telnet', 'agent', 'sshconfig'] }; }

  closeAll() { for (const id of [...this.conns.keys()]) this.closeConn(id); }
}

// Minimal SOCKS5 (no auth, CONNECT only) for dynamic forwarding
function socks5(sock, open, onErr) {
  let stage = 0; let buf = Buffer.alloc(0);
  const onData = (d) => {
    buf = Buffer.concat([buf, d]);
    if (stage === 0) {
      if (buf.length < 2 || buf.length < 2 + buf[1]) return;
      if (buf[0] !== 5) return sock.destroy();
      buf = buf.slice(2 + buf[1]);
      sock.write(Buffer.from([5, 0])); stage = 1;
    }
    if (stage === 1) {
      if (buf.length < 7) return;
      const atyp = buf[3]; let host, off;
      if (atyp === 1) { if (buf.length < 10) return; host = [...buf.slice(4, 8)].join('.'); off = 8; }
      else if (atyp === 3) { const l = buf[4]; if (buf.length < 7 + l) return; host = buf.slice(5, 5 + l).toString(); off = 5 + l; }
      else if (atyp === 4) { if (buf.length < 22) return; host = buf.slice(4, 20).toString('hex').match(/.{4}/g).join(':'); off = 20; }
      else return sock.destroy();
      const port = buf.readUInt16BE(off);
      if (buf[1] !== 1) { sock.end(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
      stage = 2; sock.removeListener('data', onData); sock.pause();
      const rest = buf.slice(off + 2);
      open(host, port, (e, stream) => {
        if (e) { onErr && onErr(`SOCKS ${host}:${port} ${e.message}`); sock.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        sock.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        if (rest.length) stream.write(rest);
        sock.pipe(stream).pipe(sock); sock.resume();
        stream.on('error', () => sock.destroy()); sock.on('error', () => stream.end());
      });
    }
  };
  sock.on('data', onData);
  sock.on('error', () => {});
}

module.exports = { SshCore, fingerprint, CoreError, safeLocalName };
