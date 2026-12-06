import { h, icon, btn, iconBtn, modal, form, toast, confirmDlg, copyText, fmtDate } from './dom.js';
import { store, list, get, put, remove, hostTitle } from '../vault.js';
import { generateKey, publicFromPrivate, detectKeyType } from '../keygen.js';
import { native } from '../transport.js';
import { runOnHost, openHostConn, errText, toastErr } from '../connect.js';
import { vaultOptions } from './hosts.js';

// ------------------- Keychain -------------------
let keychainTab = 'keys';

async function newKey() {
  const f = form([
    { key: 'label', label: 'Label', placeholder: 'My laptop key' },
    { key: 'type', label: 'Type', type: 'select', options: [{ value: 'ed25519', label: 'Ed25519 (recommended)' }, { value: 'rsa-4096', label: 'RSA 4096' }, { value: 'rsa-2048', label: 'RSA 2048' }] },
    { key: 'teamId', label: 'Vault', type: 'select', options: vaultOptions, show: () => Object.keys(store.teams).length > 0 },
  ], { type: 'ed25519' });
  const r = await modal('Generate key', f.el, [{ label: 'Cancel', value: null }, { label: 'Generate', cls: 'primary', onClick: () => f.read() }]);
  if (!r) return;
  toast('Generating…');
  const k = await generateKey(r.type, (r.label || 'zealterm').replace(/\s+/g, '-'));
  put('keys', { label: r.label || `${r.type} key`, type: k.type, privateKey: k.privateKey, publicKey: k.publicKey, fingerprint: k.fingerprint, created: Date.now() }, r.teamId);
  toast('Key generated');
}

async function importKey(existing = {}) {
  const fileIn = h('input', { type: 'file', style: { display: 'none' } });
  const f = form([
    { key: 'label', label: 'Label' },
    { key: 'privateKey', label: 'Private key', type: 'textarea', rows: 7, mono: true, placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----' },
    { key: 'passphrase', label: 'Passphrase (if encrypted)', type: 'password' },
    { key: 'publicKey', label: 'Public key (optional, auto-detected for OpenSSH keys)', type: 'textarea', rows: 2, mono: true },
    { key: 'teamId', label: 'Vault', type: 'select', options: vaultOptions, show: () => Object.keys(store.teams).length > 0 },
  ], existing);
  fileIn.onchange = async () => { const file = fileIn.files[0]; if (file) { f.els.privateKey.input.value = await file.text(); if (!f.els.label.input.value) f.els.label.input.value = file.name; } };
  const r = await modal(existing.id ? 'Edit key' : 'Import key', h('div', btn('Choose key file…', () => fileIn.click(), '', 'upload'), fileIn, f.el), [{ label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', onClick: () => f.read() }]);
  if (!r || !r.privateKey) return;
  if (detectKeyType(r.privateKey) === 'ppk') return toast('PuTTY .ppk keys: convert with PuTTYgen → Conversions → Export OpenSSH key', 'error', 6000);
  const pub = await publicFromPrivate(r.privateKey).catch(() => null);
  put('keys', { ...r, privateKey: r.privateKey.trim() + '\n', publicKey: r.publicKey || pub?.publicKey || '', fingerprint: pub?.fingerprint || r.fingerprint || '', type: pub?.type || detectKeyType(r.privateKey) }, r.teamId);
}

async function installKey(k) {
  if (!k.publicKey) return toast('This key has no public key to install', 'error');
  const sel = h('select.input', list('hosts').map((x) => h('option', { value: x.id }, hostTitle(x))));
  const ok = await modal('Install public key on host', h('div', h('p.muted', 'Appends the public key to ~/.ssh/authorized_keys on the selected host (connects with its current credentials).'), sel), [{ label: 'Cancel', value: false }, { label: 'Install', value: true, cls: 'primary' }]);
  if (!ok) return;
  const pub = k.publicKey.trim().replace(/'/g, '');
  try {
    const r = await runOnHost(get('hosts', sel.value), `mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && (grep -qxF '${pub}' ~/.ssh/authorized_keys || echo '${pub}' >> ~/.ssh/authorized_keys) && chmod 600 ~/.ssh/authorized_keys && echo OK`);
    if (/OK/.test(r.stdout)) toast('Key installed'); else toast(r.stderr || 'Install failed', 'error');
  } catch (e) { toastErr(e); }
}

async function editIdentity(i = {}) {
  const f = form([
    { key: 'label', label: 'Label', placeholder: 'deploy user' }, { key: 'username', label: 'Username' }, { key: 'password', label: 'Password', type: 'password' },
    { key: 'keyId', label: 'SSH key', type: 'select', options: () => [{ value: '', label: '— none —' }, ...list('keys').map((k) => ({ value: k.id, label: k.label }))] },
    { key: 'teamId', label: 'Vault', type: 'select', options: vaultOptions, show: () => Object.keys(store.teams).length > 0 },
  ], i);
  const r = await modal(i.id ? 'Edit identity' : 'New identity', f.el, [{ label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', onClick: () => f.read() }]);
  if (r) put('identities', r, r.teamId);
}

export function keychainView(app) {
  const tabs = h('div.seg', ['keys', 'identities'].map((t) => h('button' + (keychainTab === t ? '.on' : ''), { onclick: () => { keychainTab = t; app.render(); } }, t === 'keys' ? 'SSH keys' : 'Identities')));
  let body;
  if (keychainTab === 'keys') {
    const keys = list('keys');
    body = h('div.cards', keys.map((k) => h('div.card', h('div.card-ico', icon('key')),
      h('div.card-main', h('div.card-title', k.label), h('div.card-sub.mono', `${k.type || ''} ${k.fingerprint || ''}`)),
      k.teamId ? h('span.badge', 'team') : null,
      h('div.card-actions', iconBtn('copy', 'Copy public key', () => k.publicKey ? copyText(k.publicKey) : toast('No public key', 'error')),
        iconBtn('upload', 'Install on host', () => installKey(k)), iconBtn('edit', 'Edit', () => importKey(k)),
        iconBtn('trash', 'Delete', async () => { if (await confirmDlg('Delete key', `Delete ${k.label}?`, 'Delete', true)) remove('keys', k.id); })))));
    if (!keys.length) body = h('div.empty', 'No keys yet. Generate one or import an existing private key.');
  } else {
    const ids = list('identities');
    body = h('div.cards', ids.map((i) => h('div.card', { onclick: () => editIdentity(i) }, h('div.card-ico', icon('users')),
      h('div.card-main', h('div.card-title', i.label || i.username), h('div.card-sub', `${i.username || ''}${i.password ? ' · password' : ''}${i.keyId ? ' · ' + (get('keys', i.keyId)?.label || 'key') : ''}`)),
      i.teamId ? h('span.badge', 'team') : null,
      h('div.card-actions', iconBtn('trash', 'Delete', async (e) => { e.stopPropagation(); if (await confirmDlg('Delete identity', `Delete ${i.label || i.username}?`, 'Delete', true)) remove('identities', i.id); })))));
    if (!ids.length) body = h('div.empty', 'Identities bundle a username with a password and/or key so many hosts can share them.');
  }
  return h('div.view', h('div.view-head', h('h2', 'Keychain'), h('div.row',
    keychainTab === 'keys' ? [btn('Import', () => importKey(), '', 'download'), btn('Generate', newKey, 'primary', 'plus')] : btn('New identity', () => editIdentity(), 'primary', 'plus'))), tabs, body);
}

// ------------------- Snippets -------------------
async function editSnippet(s = {}) {
  const f = form([
    { key: 'name', label: 'Name', placeholder: 'Disk usage' },
    { key: 'script', label: 'Script', type: 'textarea', rows: 7, mono: true, placeholder: 'df -h\n# Use ${variable} to be prompted at run time' },
    { key: 'tags', label: 'Tags / package', type: 'tags' },
    { key: 'teamId', label: 'Vault', type: 'select', options: vaultOptions, show: () => Object.keys(store.teams).length > 0 },
  ], s);
  const r = await modal(s.id ? 'Edit snippet' : 'New snippet', f.el, [{ label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', onClick: () => { const v = f.read(); return v.name && v.script ? v : false; } }], { wide: true });
  if (r) put('snippets', r, r.teamId);
}

/** Replace ${var} placeholders by asking the user. */
export async function resolveSnippet(s) {
  const vars = [...new Set([...(s.script.matchAll(/\$\{([a-zA-Z_][\w-]*)\}/g))].map((m) => m[1]))];
  if (!vars.length) return s.script;
  const f = form(vars.map((v) => ({ key: v, label: v })), {});
  const r = await modal(`Run “${s.name}”`, f.el, [{ label: 'Cancel', value: null }, { label: 'Run', cls: 'primary', onClick: () => f.read() }]);
  if (!r) return null;
  return s.script.replace(/\$\{([a-zA-Z_][\w-]*)\}/g, (_, v) => r[v] ?? '');
}

async function runSnippet(app, s) {
  const hosts = list('hosts');
  const checks = hosts.map((x) => ({ x, cb: h('input', { type: 'checkbox' }) }));
  const mode = h('select.input', h('option', { value: 'exec' }, 'Execute in background and collect output'), h('option', { value: 'term' }, 'Open terminals and type it'), app.activeTerminal() ? h('option', { value: 'current' }, 'Paste into the current terminal') : null);
  const r = await modal(`Run “${s.name}”`, h('div', h('label.field', h('span', 'Mode'), mode), h('div.form-section', 'Hosts'),
    h('div.check-list', checks.map(({ x, cb }) => h('label.field.check', cb, h('span', hostTitle(x)))))),
  [{ label: 'Cancel', value: null }, { label: 'Run', cls: 'primary', onClick: () => ({ mode: mode.value, hosts: checks.filter((c) => c.cb.checked).map((c) => c.x) }) }]);
  if (!r) return;
  const script = await resolveSnippet(s); if (script == null) return;
  if (r.mode === 'current') return app.activeTerminal()?.send(script.replace(/\n/g, '\r') + '\r');
  if (!r.hosts.length) return toast('Pick at least one host', 'error');
  if (r.mode === 'term') { for (const x of r.hosts) { const t = app.openTerminal(x); const off = t.on('status', (st) => { if (st === 'connected') { off(); setTimeout(() => t.send(script.replace(/\n/g, '\r') + '\r'), 500); } }); } return; }
  const results = h('div.exec-results');
  modal(`Output: ${s.name}`, results, [], { wide: true });
  await Promise.all(r.hosts.map(async (x) => {
    const box = h('div.exec-box', h('div.exec-head', h('b', hostTitle(x)), h('span.muted', 'running…')), h('pre.exec-out', ''));
    results.appendChild(box);
    try {
      const out = await runOnHost(x, script);
      box.querySelector('.muted').textContent = `exit ${out.code}`;
      box.classList.add(out.code === 0 ? 'ok' : 'err');
      box.querySelector('pre').textContent = (out.stdout + (out.stderr ? '\n' + out.stderr : '')).trim() || '(no output)';
    } catch (e) { box.classList.add('err'); box.querySelector('.muted').textContent = 'failed'; box.querySelector('pre').textContent = errText(e); }
  }));
}

export function snippetsView(app) {
  const snips = list('snippets').sort((a, b) => a.name.localeCompare(b.name));
  return h('div.view', h('div.view-head', h('h2', 'Snippets'), btn('New snippet', () => editSnippet(), 'primary', 'plus')),
    h('p.muted.small', 'Reusable commands. Run them on many hosts at once, paste into a session, use as host startup scripts, or let autocomplete suggest them.'),
    snips.length ? h('div.cards', snips.map((s) => h('div.card', h('div.card-ico', icon('code')),
      h('div.card-main', h('div.card-title', s.name), h('div.card-sub.mono', s.script.split('\n')[0].slice(0, 80)), (s.tags || []).length ? h('div.tags', s.tags.map((t) => h('span.tag', t))) : null),
      s.teamId ? h('span.badge', 'team') : null,
      h('div.card-actions', iconBtn('play', 'Run', () => runSnippet(app, s)), iconBtn('copy', 'Copy', () => copyText(s.script)), iconBtn('edit', 'Edit', () => editSnippet(s)),
        iconBtn('trash', 'Delete', async () => { if (await confirmDlg('Delete snippet', `Delete ${s.name}?`, 'Delete', true)) remove('snippets', s.id); })))))
      : h('div.empty', 'No snippets yet.'));
}

// ------------------- Port forwarding -------------------
export const running = new Map(); // ruleId -> {connId, fwdId, bindPort}
native.on((ev) => { if (ev.type === 'conn-closed') for (const [id, r] of running) if (r.connId === ev.connId) { running.delete(id); window.dispatchEvent(new Event('zt-forwards')); } });

async function editRule(r = {}) {
  const f = form([
    { key: 'label', label: 'Label', placeholder: 'Postgres on prod' },
    { key: 'type', label: 'Type', type: 'select', options: [{ value: 'L', label: 'Local (this device → remote)' }, { value: 'R', label: 'Remote (server → this device)' }, { value: 'D', label: 'Dynamic (SOCKS5 proxy)' }] },
    { key: 'hostId', label: 'Through host', type: 'select', options: () => list('hosts').map((x) => ({ value: x.id, label: hostTitle(x) })) },
    { key: 'bindHost', label: 'Bind address', placeholder: '127.0.0.1' },
    { key: 'bindPort', label: 'Bind port', type: 'number', placeholder: '5432' },
    { key: 'destHost', label: 'Destination host', placeholder: '127.0.0.1', show: (v) => v.type !== 'D' },
    { key: 'destPort', label: 'Destination port', type: 'number', placeholder: '5432', show: (v) => v.type !== 'D' },
    { key: 'autoStart', label: 'Start automatically when the app opens', type: 'checkbox' },
    { key: 'teamId', label: 'Vault', type: 'select', options: vaultOptions, show: () => Object.keys(store.teams).length > 0 },
  ], { type: 'L', bindHost: '127.0.0.1', destHost: '127.0.0.1', ...r });
  const v = await modal(r.id ? 'Edit rule' : 'New port forwarding rule', f.el, [{ label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', onClick: () => { const x = f.read(); if (!x.hostId || x.bindPort === '') { toast('Host and bind port are required', 'error'); return false; } return x; } }]);
  if (v) put('forwards', v, v.teamId);
}

const startingRules = new Set();
export async function startRule(rule) {
  if (running.has(rule.id) || startingRules.has(rule.id)) return; // double-click / auto-start overlap
  startingRules.add(rule.id);
  try { await startRuleInner(rule); } finally { startingRules.delete(rule.id); }
}
async function startRuleInner(rule) {
  const host = get('hosts', rule.hostId); if (!host) throw new Error('Host not found');
  const { connId } = await openHostConn(host);
  try {
    const { fwdId, bindPort } = await native.call('forwardStart', connId, { type: rule.type, bindHost: rule.bindHost, bindPort: Number(rule.bindPort), destHost: rule.destHost, destPort: Number(rule.destPort) });
    running.set(rule.id, { connId, fwdId, bindPort });
  } catch (e) { native.call('closeConn', connId).catch(() => {}); throw e; }
  window.dispatchEvent(new Event('zt-forwards'));
}
export async function stopRule(rule) {
  const r = running.get(rule.id); if (!r) return;
  await native.call('forwardStop', r.fwdId).catch(() => {}); await native.call('closeConn', r.connId).catch(() => {});
  running.delete(rule.id); window.dispatchEvent(new Event('zt-forwards'));
}

export function forwardsView(app) {
  const rules = list('forwards');
  const desc = (r) => r.type === 'D' ? `SOCKS5 on ${r.bindHost || '127.0.0.1'}:${r.bindPort}` : r.type === 'L' ? `${r.bindHost || '127.0.0.1'}:${r.bindPort} → ${r.destHost}:${r.destPort}` : `server ${r.bindHost || '127.0.0.1'}:${r.bindPort} → ${r.destHost}:${r.destPort} (here)`;
  return h('div.view', h('div.view-head', h('h2', 'Port forwarding'), btn('New rule', () => editRule(), 'primary', 'plus')),
    rules.length ? h('div.cards', rules.map((r) => {
      const on = running.has(r.id);
      return h('div.card', h('div.card-ico' + (on ? '.live' : ''), icon('plug')),
        h('div.card-main', h('div.card-title', `${r.label || 'Rule'} `, h('span.pill', { L: 'Local', R: 'Remote', D: 'Dynamic' }[r.type])), h('div.card-sub.mono', desc(r)), h('div.card-sub', `via ${hostTitle(get('hosts', r.hostId) || { address: '?' })}`)),
        r.teamId ? h('span.badge', 'team') : null,
        h('div.card-actions',
          on ? btn('Stop', () => stopRule(r).then(() => app.render()), 'danger', 'stop') : btn('Start', async () => { try { await startRule(r); toast('Forwarding started'); } catch (e) { toastErr(e); } app.render(); }, 'primary', 'play'),
          iconBtn('edit', 'Edit', () => editRule(r)), iconBtn('trash', 'Delete', async () => { if (await confirmDlg('Delete rule', 'Delete this rule?', 'Delete', true)) { await stopRule(r); remove('forwards', r.id); } })));
    })) : h('div.empty', 'Tunnel databases, admin panels and internal services through any host. Dynamic rules give you a SOCKS5 proxy.'));
}

// ------------------- Known hosts -------------------
export function knownHostsView(app) {
  const items = list('knownHosts').sort((a, b) => a.host.localeCompare(b.host));
  return h('div.view', h('div.view-head', h('h2', 'Known hosts')),
    h('p.muted.small', 'Host keys you have trusted. ZealTerm warns you if a server presents a different key.'),
    items.length ? h('div.table', items.map((k) => h('div.trow', h('span', `${k.host}:${k.port}`), h('span.muted', k.keyType), h('code.fp', k.fingerprint), h('span.muted', fmtDate(k.added)),
      iconBtn('trash', 'Remove', async () => { if (await confirmDlg('Remove known host', `Forget the key for ${k.host}?`, 'Remove', true)) remove('knownHosts', k.id); }))))
      : h('div.empty', 'No trusted host keys yet.'));
}
