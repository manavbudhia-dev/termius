// Connection flow: host key verification prompts, password prompts, jump chains.
import { native } from './transport.js';
import { buildConnConfig, put, list, remove, hostTitle, get } from './vault.js';
import { h, modal, toast } from './ui/dom.js';

async function hostKeyPrompt(e) {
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
      if (e.code === 'AUTH_FAILED' && !overrides._asked) {
        const pw = h('input.input', { type: 'password', placeholder: 'Password' });
        const save = h('input', { type: 'checkbox' });
        const ok = await modal(`Password for ${cfg.username}@${cfg.host}`, h('div', h('p.muted', e.message), pw, h('label.field.check', save, h('span', 'Save password to this host'))),
          [{ label: 'Cancel', value: false }, { label: 'Connect', value: true, cls: 'primary' }]);
        if (!ok || !pw.value) throw e;
        overrides.password = pw.value; overrides._asked = true;
        if (save.checked) { const cur = get('hosts', host.id); if (cur) put('hosts', { ...cur, password: pw.value }); }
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
