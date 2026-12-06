// SSH key generation and parsing in pure JS (works on desktop + Android WebView).
import { ed25519 } from '@noble/curves/ed25519.js';
import { b64, unb64, unb64url, randomBytes, sha256, enc } from './crypto.js';

class W {
  constructor() { this.parts = []; }
  u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); this.parts.push(b); return this; }
  bytes(b) { this.parts.push(b); return this; }
  str(s) { const b = typeof s === 'string' ? enc.encode(s) : s; this.u32(b.length); this.parts.push(b); return this; }
  mpint(b) { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.subarray(i); if (b[0] & 0x80) { const n = new Uint8Array(b.length + 1); n.set(b, 1); b = n; } return this.str(b); }
  out() { const len = this.parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(len); let off = 0; for (const p of this.parts) { o.set(p, off); off += p.length; } return o; }
}

function pem(bytes) {
  const s = b64(bytes).match(/.{1,70}/g).join('\n');
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${s}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

function opensshPrivate(type, pubBlob, privFields, comment) {
  const check = randomBytes(4);
  const priv = new W().bytes(check).bytes(check).str(type);
  privFields(priv);
  priv.str(comment);
  let p = priv.out();
  const pad = (8 - (p.length % 8)) % 8;
  if (pad) { const n = new Uint8Array(p.length + pad); n.set(p); for (let i = 0; i < pad; i++) n[p.length + i] = i + 1; p = n; }
  const all = new W().bytes(enc.encode('openssh-key-v1\0')).str('none').str('none').str('').u32(1).str(pubBlob).str(p).out();
  return pem(all);
}

export async function fingerprintBlob(blob) { return 'SHA256:' + b64(await sha256(blob)).replace(/=+$/, ''); }

export async function generateKey(type = 'ed25519', comment = 'zealterm') {
  if (type === 'ed25519') {
    const seed = randomBytes(32);
    const pub = ed25519.getPublicKey(seed);
    const blob = new W().str('ssh-ed25519').str(pub).out();
    const sk = new Uint8Array(64); sk.set(seed); sk.set(pub, 32);
    const privateKey = opensshPrivate('ssh-ed25519', blob, (w) => w.str(pub).str(sk), comment);
    return { type, privateKey, publicKey: `ssh-ed25519 ${b64(blob)} ${comment}`, fingerprint: await fingerprintBlob(blob) };
  }
  const bits = type === 'rsa-2048' ? 2048 : 4096;
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const [n, e, d, p, q, qi] = [j.n, j.e, j.d, j.p, j.q, j.qi].map(unb64url);
  const blob = new W().str('ssh-rsa').mpint(e).mpint(n).out();
  const privateKey = opensshPrivate('ssh-rsa', blob, (w) => w.mpint(n).mpint(e).mpint(d).mpint(qi).mpint(p).mpint(q), comment);
  return { type: 'rsa', privateKey, publicKey: `ssh-rsa ${b64(blob)} ${comment}`, fingerprint: await fingerprintBlob(blob) };
}

/** Pull the public key out of an OpenSSH private key (works even when the key is passphrase-encrypted). */
export async function publicFromPrivate(privateKey) {
  const m = privateKey.match(/-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/);
  if (!m) return null;
  const buf = unb64(m[1].replace(/\s+/g, ''));
  const dv = new DataView(buf.buffer);
  let off = 15; // "openssh-key-v1\0"
  const readStr = () => { const l = dv.getUint32(off); off += 4; const s = buf.subarray(off, off + l); off += l; return s; };
  const cipher = new TextDecoder().decode(readStr()); readStr(); readStr();
  off += 4; // number of keys
  const blob = readStr();
  const tl = new DataView(blob.buffer, blob.byteOffset).getUint32(0);
  const type = new TextDecoder().decode(blob.subarray(4, 4 + tl));
  return { publicKey: `${type} ${b64(blob)}`, type, encrypted: cipher !== 'none', fingerprint: await fingerprintBlob(blob) };
}

export function detectKeyType(privateKey) {
  if (/BEGIN RSA PRIVATE KEY/.test(privateKey)) return 'rsa';
  if (/BEGIN EC PRIVATE KEY/.test(privateKey)) return 'ecdsa';
  if (/BEGIN OPENSSH PRIVATE KEY/.test(privateKey)) return 'openssh';
  if (/PuTTY-User-Key-File/.test(privateKey)) return 'ppk';
  return 'unknown';
}
