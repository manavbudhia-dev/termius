// Connection flow: host key verification prompts, password prompts, jump chains.
import { native } from './transport.js';
import { buildConnConfig, put, list, remove, hostTitle, get } from './vault.js';
import { h, icon, modal, toast } from './ui/dom.js';
import { publicFromPrivate } from './keygen.js';

// If two tabs connect to the same server at once, show one prompt and share the answer
// (instead of stacking identical dialogs on top of each other).
const pendingPrompts = new Map();
function once(key, fn) {
  if (pendingPrompts.has(key)) return pendingPrompts.get(key);
  const p = fn().finally(() => pendingPrompts.delete(key));
  pendingPrompts.set(key, p);
  return p;
}

/** Login dialog after a failed attempt: password OR an SSH key (Oracle/AWS servers use keys). */
function loginPrompt(cfg, message, tries) {
  return once(`login:${cfg.username}@${cfg.host}:${cfg.port}`, async () => {
    let method = cfg.privateKey ? 'password' : (tries === 0 ? 'password' : 'key');
    const pw = h('input.input', { type: 'password', placeholder: 'Server password', autocomplete: 'new-password' });
    const keys = list('keys');
    const keySel = h('select.input', h('option', { value: '' }, keys.length ? 'Choose a saved key…' : 'No saved keys yet'), keys.map((k) => h('option', { value: k.id }, k.label)));
    if (!keys.length) keySel.style.display = 'none';
    const keyText = h('textarea.input.mono', { rows: 4, placeholder: 'Or paste your private key here (starts with -----BEGIN)' });
    const keyFile = h('input', { type: 'file', style: { display: 'none' }, onchange: async () => { const f = keyFile.files[0]; if (f) { keyText.value = await f.text(); keySel.value = ''; } } });
    const passphrase = h('input.input', { type: 'password', placeholder: 'Key passphrase (only if your key has one)' });
    const save = h('input', { type: 'checkbox', checked: true });
    const pwBlock = h('div', pw);
    const keyBlock = h('div.newkey', keySel, h('button.btn', { type: 'button', onclick: () => keyFile.click() }, icon('upload', 16), h('span', 'Choose key file (.key / .pem)…')), keyFile, keyText, passphrase);
    const seg = h('div.seg.full');
    const setMethod = (m) => { method = m; seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m === m)); pwBlock.style.display = m === 'password' ? '' : 'none'; keyBlock.style.display = m === 'key' ? '' : 'none'; };
    seg.append(h('button', { type: 'button', 'data-m': 'password', onclick: () => setMethod('password') }, 'Password'), h('button', { type: 'button', 'data-m': 'key', onclick: () => setMethod('key') }, 'SSH key'));
    setMethod(method);
    const hint = tries > 0 ? 'That did not work. Check the password or key and try again.' : 'Oracle Cloud, AWS and most cloud servers need the SSH key file you downloaded when creating the server, not a password.';
    const r = await modal(`Log in to ${cfg.username}@${cfg.host}`, h('div', h('p.muted', hint), seg, pwBlock, keyBlock, h('label.field.check', save, h('span', 'Remember for this server'))), [
      { label: 'Cancel', value: null },
      { label: 'Connect', cls: 'primary', onClick: async () => {
        if (method === 'password') { if (!pw.value) { toast('Enter the password', 'error'); return false; } return { password: pw.value, save: save.checked }; }
        if (keySel.value) return { keyId: keySel.value, save: save.checked };
        const pk = keyText.value.trim();
        if (!pk) { toast('Choose your key file or paste the key', 'error'); return false; }
        if (/PuTTY-User-Key-File/.test(pk)) { toast('This is a PuTTY .ppk key. In PuTTYgen choose Conversions → Export OpenSSH key and use that file.', 'error', 7000); return false; }
        if (!/BEGIN [A-Z ]*PRIVATE KEY/.test(pk)) { toast('That is not a private key file (it should start with -----BEGIN … PRIVATE KEY)', 'error', 6000); return false; }
        const pub = await publicFromPrivate(pk + '\n').catch(() => null);
        const k = put('keys', { label: `${cfg.host} key`, privateKey: pk + '\n', passphrase: passphrase.value || '', publicKey: pub?.publicKey || '', fingerprint: pub?.fingerprint || '', type: pub?.type || 'openssh', created: Date.now() });
        return { keyId: k.id, save: save.checked };
      } },
    ]);
    return r;
  });
}

async function hostKeyPrompt(e) {
  return once(`hostkey:${e.host}:${e.port}:${e.fingerprint}`, () => hostKeyPromptInner(e));
}
async function hostKeyPromptInner(e) {
  const mismatch = e.code === 'HOSTKEY_MISMATCH';
  const body = h('div',
    mismatch
      ? h('div.alert.danger', h('b', 'WARNING: the host key has changed.'), h('p', 'Someone could be intercepting this connection, or the server was reinstalled. Only continue if you expected this.'))
      : h('p.muted', `First connection to ${e.host}:${e.port}. Verify the fingerprint matches the server before trusting it.`),
    h('div.kv', h('span', 'Host'), h('code', `${e.host}:${e.port}`), h('span', 'Key type'), h('code', e.keyType || '?'), h('span', 'Fingerprint'), h('code.fp', e.fingerprint)),
  );
  return modal(mismatch ? 'Host key changed' : 'Verify host', body, [
    { label: 'Cancel', value: false },
    { label: mismatch ? 'Replace key & connect' : 'Trust & connect', value: true, cls: mismatch ? 'danger' : 'primary' },
  ]);
}

export async function trustHostKey({ host, port, fingerprint, keyType }, replace) {
  if (replace) list('knownHosts').filter((k) => k.host === host && Number(k.port) === Number(port)).forEach((k) => remove('knownHosts', k.id));
  put('knownHosts', { host, port: Number(port), fingerprint, keyType, added: Date.now() });
}

/** Opens a connection for a host, handling prompts. Returns {connId, cfg}. */
export async function openHostConn(host, { onStatus = () => {} } = {}) {
  const overrides = {};
  let logins = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const cfg = { ...buildConnConfig(host), ...overrides };
    onStatus(`Connecting to ${hostTitle(host)}${cfg.jump ? ` via ${cfg.jump.length} jump host(s)` : ''}…`);
    try {
      const r = await native.call('openConn', cfg);
      return { ...r, cfg };
    } catch (e) {
      if (e.code === 'HOSTKEY_UNKNOWN' || e.code === 'HOSTKEY_MISMATCH') {
        if (!(await hostKeyPrompt(e))) throw Object.assign(new Error('Host key not trusted'), { code: 'CANCELLED' });
        await trustHostKey(e, e.code === 'HOSTKEY_MISMATCH');
        continue;
      }
      if (e.code === 'AUTH_FAILED' && logins < 3) {
        const r = await loginPrompt(cfg, e.message, logins++);
        if (!r) throw Object.assign(new Error('Login cancelled'), { code: 'CANCELLED', cause: e });
        const cur = host.id ? get('hosts', host.id) : null;
        if (r.password) {
          overrides.password = r.password; overrides.privateKey = undefined;
          if (r.save && cur) put('hosts', { ...cur, password: r.password, keyId: '' });
        } else {
          const k = get('keys', r.keyId);
          overrides.privateKey = k?.privateKey; overrides.passphrase = k?.passphrase || undefined; overrides.password = undefined;
          if (r.save && cur) put('hosts', { ...cur, keyId: r.keyId, password: '' });
        }
        continue;
      }
      throw e;
    }
  }
  throw new Error('Too many attempts');
}

/** Run a command on a host (used by snippets on multiple hosts, key export, etc). */
export async function runOnHost(host, command) {
  const { connId } = await openHostConn(host);
  try { return await native.call('exec', connId, command); }
  finally { native.call('closeConn', connId).catch(() => {}); }
}

export function errText(e) {
  if (!e) return 'Unknown error';
  if (e.code === 'ECONNREFUSED') return 'Connection refused';
  if (e.code === 'ENOTFOUND') return 'Host not found (DNS)';
  if (e.code === 'ETIMEDOUT' || /Timed out/i.test(e.message)) return 'Connection timed out';
  return e.message || String(e);
}

export function toastErr(e) { if (e?.code !== 'CANCELLED') toast(errText(e), 'error', 5000); }
