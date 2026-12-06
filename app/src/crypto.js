// WebCrypto helpers shared by vault, sync, teams and session sharing.
const subtle = crypto.subtle;
export const enc = new TextEncoder();
export const dec = new TextDecoder();

export function b64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function unb64(s) { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
export function b64url(buf) { return b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
export function unb64url(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return unb64(s); }
export function hex(buf) { return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
export function randomBytes(n) { return crypto.getRandomValues(new Uint8Array(n)); }
export function uid() { return b64url(randomBytes(12)); }

export async function pbkdf2Bits(password, salt, iterations, bits = 256) {
  const base = await subtle.importKey('raw', typeof password === 'string' ? enc.encode(password) : password, 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: typeof salt === 'string' ? enc.encode(salt) : salt, iterations }, base, bits));
}

export async function hkdfBits(ikm, info, bits = 256) {
  const base = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) }, base, bits));
}

export function aesKey(raw, extractable = false) { return subtle.importKey('raw', raw, 'AES-GCM', extractable, ['encrypt', 'decrypt']); }

export async function encryptJSON(key, obj) {
  // Serialise before the first await: callers rely on this being a snapshot of obj at call time.
  const pt = enc.encode(JSON.stringify(obj));
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, pt);
  return { iv: b64(iv), ct: b64(ct) };
}
export async function decryptJSON(key, box) {
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct));
  return JSON.parse(dec.decode(pt));
}
export async function encryptBytes(key, bytes) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
}
export async function decryptBytes(key, data) {
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12) }, key, data.subarray(12)));
}
export async function sha256(data) { return new Uint8Array(await subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data)); }

// ---- ECDH P-256 for team key wrapping ----
export async function genEcdh() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { publicJwk: await subtle.exportKey('jwk', kp.publicKey), privateJwk: await subtle.exportKey('jwk', kp.privateKey) };
}
const importPub = (jwk) => subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
const importPriv = (jwk) => subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);

/** Encrypt raw bytes (e.g. a team key) so only the holder of recipientPubJwk's private key can read it. */
export async function wrapFor(recipientPubJwk, rawBytes) {
  const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: await importPub(recipientPubJwk) }, eph.privateKey, 256));
  const k = await aesKey(await hkdfBits(shared, 'zealterm-wrap'));
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, k, rawBytes);
  return { eph: await subtle.exportKey('jwk', eph.publicKey), iv: b64(iv), ct: b64(ct) };
}
export async function unwrapWith(privateJwk, wrapped) {
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: await importPub(wrapped.eph) }, await importPriv(privateJwk), 256));
  const k = await aesKey(await hkdfBits(shared, 'zealterm-wrap'));
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(wrapped.iv) }, k, unb64(wrapped.ct)));
}
export async function jwkFingerprint(jwk) {
  const h = await sha256(`${jwk.x}.${jwk.y}`);
  return hex(h).slice(0, 24).match(/.{4}/g).join(' ');
}
