import { h, icon, btn, iconBtn, modal, form, toast, confirmDlg, promptDlg } from './dom.js';
import { store, list, get, put, remove, hostTitle, groupChain, effectiveHost } from '../vault.js';
import { native } from '../transport.js';
import { publicFromPrivate } from '../keygen.js';

const COLORS = ['', '#5eead4', '#7aa2f7', '#bb9af7', '#f7768e', '#e0af68', '#9ece6a', '#ff9e64'];
let currentGroup = null, query = '', tagFilter = null;

export const vaultOptions = () => [{ value: '', label: 'Personal vault' }, ...Object.values(store.teams).map((t) => ({ value: t.id, label: `Team: ${t.name}` }))];
const groupOptions = (exclude) => [{ value: '', label: '— none —' }, ...list('groups').filter((g) => g.id !== exclude).map((g) => ({ value: g.id, label: groupChain(g.id).map((x) => x.name).join(' / ') }))];
const identityOptions = () => [{ value: '', label: '— none —' }, ...list('identities').map((i) => ({ value: i.id, label: `${i.label || i.username}${i.teamId ? ' (team)' : ''}` }))];
const keyOptions = () => [{ value: '', label: '— none —' }, ...list('keys').map((k) => ({ value: k.id, label: `${k.label}${k.teamId ? ' (team)' : ''}` }))];
const hostOptions = (exclude) => [{ value: '', label: '— direct —' }, ...list('hosts').filter((x) => x.id !== exclude).map((x) => ({ value: x.id, label: hostTitle(x) }))];
const snippetOptions = () => [{ value: '', label: '— none —' }, ...list('snippets').map((s) => ({ value: s.id, label: s.name }))];

let appRef = null;

/** "ubuntu@1.2.3.4:2222" -> { username, address, port } */
export function parseAddress(text) {
  let t = (text || '').trim().replace(/^ssh\s+/i, '');
  let username = '', port = '';
  const pm = t.match(/(?:^|\s)-p\s*(\d+)/); if (pm) { port = pm[1]; t = t.replace(pm[0], ' ').trim(); }
  if (t.includes('@')) { username = t.slice(0, t.lastIndexOf('@')); t = t.slice(t.lastIndexOf('@') + 1); }
  const m = t.match(/^\[?([^\]]+?)\]?:(\d+)$/); // host:port (not bare IPv6)
  if (m && !(t.split(':').length > 2 && !t.startsWith('['))) { t = m[1]; port = m[2]; }
  return { username: username.trim(), address: t.trim(), port };
}

/** Simple "Add server" form: address, username, password or key. Everything else sits under "More options". */
export async function editHost(host = {}, defaults = {}) {
  host = { port: '', protocol: 'ssh', groupId: currentGroup || '', ...defaults, ...host };
  const existingKey = get('keys', host.keyId);
  let method = host.keyId || (!host.password && host.identityId) ? 'key' : 'password';

  const addr = h('input.input.big', { placeholder: 'e.g. 152.67.10.20 or ubuntu@myserver.com', value: host.address ? `${host.address}${host.port && host.port != 22 ? ':' + host.port : ''}` : '', autocomplete: 'off', autocapitalize: 'off', spellcheck: false });
  const user = h('input.input', { placeholder: 'e.g. ubuntu', value: host.username || '', autocomplete: 'off', autocapitalize: 'off', spellcheck: false });
  const pass = h('input.input', { type: 'password', placeholder: 'Server password', value: host.password || '', autocomplete: 'new-password' });
  const showPw = h('button.link-btn', { type: 'button', onclick: () => { pass.type = pass.type === 'password' ? 'text' : 'password'; showPw.textContent = pass.type === 'password' ? 'Show' : 'Hide'; } }, 'Show');
  const name = h('input.input', { placeholder: 'e.g. My Oracle server (optional)', value: host.label || '' });
  addr.addEventListener('input', () => { const p = parseAddress(addr.value); if (p.username && !user.value) user.value = p.username; });
  addr.addEventListener('blur', () => { const p = parseAddress(addr.value); if (p.username) { user.value = p.username; addr.value = p.address + (p.port ? ':' + p.port : ''); } });

  // key picker: existing key, or paste / choose a file (saved to Keys automatically)
  const keys = list('keys');
  const keySel = h('select.input', h('option', { value: '' }, keys.length ? 'Choose a saved key…' : 'No saved keys yet'),
    keys.map((k) => h('option', { value: k.id, selected: k.id === host.keyId }, k.label)), h('option', { value: '__new' }, '+ Paste or upload a key file'));
  const keyText = h('textarea.input.mono', { rows: 5, placeholder: 'Paste your private key here (starts with -----BEGIN)' });
  const keyFile = h('input', { type: 'file', style: { display: 'none' }, onchange: async () => { const f = keyFile.files[0]; if (f) keyText.value = await f.text(); } });
  const passphrase = h('input.input', { type: 'password', placeholder: 'Key passphrase (only if your key has one)' });
  const newKeyBox = h('div.newkey', keyText, h('div.row', h('button.btn', { type: 'button', onclick: () => keyFile.click() }, icon('upload', 16), h('span', 'Choose key file…')), keyFile), passphrase);
  const syncKeyBox = () => { newKeyBox.style.display = (keySel.value === '__new' || (!keys.length)) ? '' : 'none'; };
  keySel.addEventListener('change', syncKeyBox); setTimeout(syncKeyBox);
  if (!keys.length) keySel.style.display = 'none';

  const pwBlock = h('div.auth-block', h('label.field', h('span', 'Password'), h('div.pw-row', pass, showPw)));
  const keyBlock = h('div.auth-block', h('label.field', h('span', 'SSH key'), keySel), newKeyBox,
    h('small.muted', 'Oracle, AWS and most cloud servers use a key file (.key or .pem) instead of a password.'));
  const seg = h('div.seg.full');
  const setMethod = (m) => {
    method = m;
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m === m));
    pwBlock.style.display = m === 'password' ? '' : 'none'; keyBlock.style.display = m === 'key' ? '' : 'none';
  };
  seg.append(h('button', { type: 'button', 'data-m': 'password', onclick: () => setMethod('password') }, 'Password'), h('button', { type: 'button', 'data-m': 'key', onclick: () => setMethod('key') }, 'SSH key'));
  setTimeout(() => setMethod(method));

  // advanced, collapsed
  const adv = form([
    { key: 'protocol', label: 'Protocol', type: 'select', options: [{ value: 'ssh', label: 'SSH' }, ...(native.kind === 'electron' || native.kind === 'web' ? [{ value: 'telnet', label: 'Telnet' }] : [])] },
    { key: 'groupId', label: 'Folder (group)', type: 'select', options: () => groupOptions() },
    { key: 'tags', label: 'Tags', type: 'tags', placeholder: 'prod, web' },
    { key: 'color', label: 'Color', type: 'select', options: COLORS.map((c, i) => ({ value: c, label: ['None', 'Teal', 'Blue', 'Purple', 'Red', 'Amber', 'Green', 'Orange'][i] })) },
    { key: 'identityId', label: 'Saved login (identity)', type: 'select', options: identityOptions, hint: 'Reuse one username + password/key across many servers.' },
    { key: 'jumpId', label: 'Connect through another server (jump host)', type: 'select', options: () => hostOptions(host.id) },
    { key: 'startupSnippetId', label: 'Run a snippet after login', type: 'select', options: snippetOptions },
    { key: 'agentForward', label: 'Agent forwarding', type: 'checkbox', hint: 'Desktop only: uses your local ssh-agent / Pageant' },
    { key: 'useAgent', label: 'Log in with local ssh-agent', type: 'checkbox' },
    { key: 'env', label: 'Environment variables', type: 'textarea', rows: 2, mono: true, placeholder: 'LANG=en_US.UTF-8' },
  ], host);
  const hasTeams = Object.keys(store.teams).length > 0;
  const teamSel = h('select.input', vaultOptions().map((o) => h('option', { value: o.value, selected: o.value === (host.teamId || '') }, o.value ? o.label.replace('Team: ', 'Shared with team: ') : 'Only me (personal)')));
  const more = h('details.more', { open: !!(host.jumpId || host.identityId || host.startupSnippetId || host.env || (host.tags || []).length) },
    h('summary', 'More options'), adv.el);

  const body = h('div.simple-host',
    h('label.field', h('span', 'Server address'), addr, h('small.muted', 'IP address or domain. You can also paste a full ssh command like ubuntu@1.2.3.4')),
    h('label.field', h('span', 'Username'), user, h('small.muted', 'Usually ubuntu (Oracle Ubuntu), opc (Oracle Linux), root, or ec2-user (AWS)')),
    h('div.field', h('span.flabel', 'How do you log in?'), seg),
    pwBlock, keyBlock,
    h('label.field', h('span', 'Name'), name),
    hasTeams ? h('label.field', h('span', 'Who can use it?'), teamSel) : null,
    more,
  );

  const collect = async () => {
    const p = parseAddress(addr.value);
    if (!p.address) { toast('Enter the server address', 'error'); addr.focus(); return false; }
    const username = user.value.trim() || p.username;
    if (!username && !adv.read().identityId) { toast('Enter the username (e.g. ubuntu)', 'error'); user.focus(); return false; }
    const v = { ...adv.read(), teamId: hasTeams ? teamSel.value : (host.teamId || ''), label: name.value.trim(), address: p.address, port: p.port ? Number(p.port) : (host.port || ''), username };
    if (method === 'password') { v.password = pass.value; v.keyId = ''; }
    else {
      v.password = '';
      if (keySel.value && keySel.value !== '__new') v.keyId = keySel.value;
      else if (keyText.value.trim()) {
        const pk = keyText.value.trim() + '\n';
        if (/PuTTY-User-Key-File/.test(pk)) { toast('This is a PuTTY .ppk key. In PuTTYgen choose Conversions → Export OpenSSH key, then use that file.', 'error', 7000); return false; }
        if (!/BEGIN [A-Z ]*PRIVATE KEY/.test(pk)) { toast('That does not look like a private key (it should start with -----BEGIN)', 'error'); return false; }
        const pub = await publicFromPrivate(pk).catch(() => null);
        const k = put('keys', { label: `${v.label || p.address} key`, privateKey: pk, passphrase: passphrase.value || '', publicKey: pub?.publicKey || '', fingerprint: pub?.fingerprint || '', type: pub?.type || 'openssh', created: Date.now() }, v.teamId || '');
        v.keyId = k.id;
      } else if (existingKey) v.keyId = existingKey.id;
      else if (!v.identityId && !v.useAgent) { toast('Choose or paste your SSH key', 'error'); return false; }
    }
    return v;
  };

  const r = await modal(host.id ? 'Edit server' : 'Add a server', body, [
    { label: 'Cancel', value: null },
    { label: 'Save', onClick: async () => { const v = await collect(); return v ? { v, connect: false } : false; } },
    { label: host.id ? 'Save' : 'Save & connect', cls: 'primary', onClick: async () => { const v = await collect(); return v ? { v, connect: !host.id } : false; } },
  ].filter((x, i, arr) => !(host.id && i === 1)));
  if (!r) return null;
  const v = { ...host, ...r.v };
  if (v.teamId && v.teamId !== host.teamId) await shareDeps(v, v.teamId);
  const saved = put('hosts', v, v.teamId || '');
  if (r.connect && appRef) appRef.openTerminal(saved);
  return saved;
}

/** One-line connect: "ubuntu@1.2.3.4" -> opens a terminal (asks for the password if needed). */
async function quickConnect(app, text, save) {
  const p = parseAddress(text);
  if (!p.address) return toast('Type a server like ubuntu@1.2.3.4', 'error');
  if (!p.username) {
    const u = await promptDlg('Username', `Which user should log in to ${p.address}?`, 'ubuntu');
    if (!u) return; p.username = u.trim();
  }
  const host = { label: '', address: p.address, port: p.port ? Number(p.port) : '', username: p.username };
  const target = save ? put('hosts', host) : { ...host, id: 'quick-' + Date.now() };
  app.openTerminal(target);
}

/** When a host moves into a team, offer to move the identity/key it depends on too. */
async function shareDeps(host, teamId) {
  const deps = [];
  if (host.identityId) { const i = get('identities', host.identityId); if (i && i.teamId !== teamId) deps.push(['identities', i, i.label || i.username]); }
  if (host.keyId) { const k = get('keys', host.keyId); if (k && k.teamId !== teamId) deps.push(['keys', k, k.label]); }
  if (!deps.length) return;
  if (await confirmDlg('Share credentials too?', `This host uses ${deps.map((d) => d[2]).join(', ')}. Move ${deps.length > 1 ? 'them' : 'it'} to the team vault so teammates can connect?`, 'Share credentials')) {
    for (const [c, it] of deps) put(c, { ...it }, teamId);
  }
}

export async function editGroup(g = {}) {
  const f = form([
    { key: 'name', label: 'Name', placeholder: 'Production' },
    { key: 'parentId', label: 'Parent group', type: 'select', options: () => groupOptions(g.id) },
    { type: 'section', label: 'Defaults inherited by hosts in this group' },
    { key: 'd_username', label: 'Username' }, { key: 'd_port', label: 'Port', type: 'number' },
    { key: 'd_identityId', label: 'Identity', type: 'select', options: identityOptions },
    { key: 'd_keyId', label: 'SSH key', type: 'select', options: keyOptions },
    { key: 'd_jumpId', label: 'Jump host', type: 'select', options: () => hostOptions() },
    { key: 'teamId', label: 'Vault', type: 'select', options: vaultOptions, show: () => Object.keys(store.teams).length > 0 },
  ], { parentId: currentGroup || '', ...g, ...Object.fromEntries(Object.entries(g.defaults || {}).map(([k, v]) => ['d_' + k, v])) });
  const r = await modal(g.id ? 'Edit group' : 'New group', f.el, [{ label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', onClick: () => { const v = f.read(); if (!v.name) return false; return v; } }]);
  if (!r) return;
  const defaults = {}; for (const k of Object.keys(r)) if (k.startsWith('d_')) { defaults[k.slice(2)] = r[k]; delete r[k]; }
  put('groups', { ...r, defaults }, r.teamId || '');
}

export async function importSshConfig() {
  let text = '';
  if (native.kind === 'electron' || native.kind === 'web') text = await native.call('readSshConfig').catch(() => '');
  const ta = h('textarea.input.mono', { rows: 10, placeholder: 'Paste ~/.ssh/config here' }, text);
  const ok = await modal('Import from SSH config', h('div', h('p.muted', 'Hosts with HostName / User / Port / ProxyJump are imported. Wildcard entries are skipped.'), ta), [{ label: 'Cancel', value: false }, { label: 'Import', value: true, cls: 'primary' }]);
  if (!ok) return;
  const entries = []; let cur = null;
  for (const raw of ta.value.split('\n')) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    const [k, ...rest] = line.split(/\s+/); const v = rest.join(' ');
    if (/^host$/i.test(k)) { cur = { alias: v.split(/\s+/)[0], opts: {} }; if (!/[*?!]/.test(cur.alias)) entries.push(cur); }
    else if (cur) cur.opts[k.toLowerCase()] = v;
  }
  const byAlias = {};
  for (const e of entries) {
    byAlias[e.alias] = put('hosts', { label: e.alias, address: e.opts.hostname || e.alias, port: e.opts.port ? Number(e.opts.port) : '', username: e.opts.user || '', agentForward: /yes/i.test(e.opts.forwardagent || ''), tags: ['imported'] });
  }
  for (const e of entries) if (e.opts.proxyjump && byAlias[e.opts.proxyjump.split(',')[0]]) put('hosts', { ...byAlias[e.alias], jumpId: byAlias[e.opts.proxyjump.split(',')[0]].id });
  toast(`Imported ${entries.length} host(s)`);
}

function quickBar(app, big = false) {
  const inp = h('input.input' + (big ? '.big' : ''), { placeholder: 'ubuntu@152.67.10.20', autocomplete: 'off', autocapitalize: 'off', spellcheck: false,
    onkeydown: (e) => { if (e.key === 'Enter') quickConnect(app, inp.value, save.checked); } });
  const save = h('input', { type: 'checkbox', checked: true });
  return h('div.quick' + (big ? '.big' : ''),
    h('div.quick-row', icon('bolt', 18), inp, btn('Connect', () => quickConnect(app, inp.value, save.checked), 'primary')),
    h('label.quick-save', save, h('span', 'Save to my servers')));
}

export function hostsView(app) {
  appRef = app;
  const groups = list('groups');
  const allHosts = list('hosts');
  const tags = [...new Set(allHosts.flatMap((x) => x.tags || []))].sort();
  const q = query.toLowerCase();
  const searching = !!q || !!tagFilter;
  const hosts = allHosts.filter((x) => {
    if (tagFilter && !(x.tags || []).includes(tagFilter)) return false;
    if (q) return [x.label, x.address, x.username, ...(x.tags || [])].some((v) => (v || '').toLowerCase().includes(q));
    return (x.groupId || null) === currentGroup || (!get('groups', x.groupId) && currentGroup === null && x.groupId);
  }).sort((a, b) => hostTitle(a).localeCompare(hostTitle(b)));
  const subGroups = searching ? [] : groups.filter((g) => (g.parentId || null) === currentGroup && (!g.parentId || get('groups', g.parentId) || currentGroup === null)).sort((a, b) => a.name.localeCompare(b.name));

  const search = h('input.input.search', { placeholder: 'Search hosts, tags, addresses…', value: query, oninput: (e) => { query = e.target.value; app.render(); setTimeout(() => { const s = document.querySelector('.search'); s && (s.focus(), s.setSelectionRange(s.value.length, s.value.length)); }); } });
  const crumbs = h('div.crumbs', h('a', { onclick: () => { currentGroup = null; app.render(); } }, 'All servers'),
    ...groupChain(currentGroup).flatMap((g) => [icon('chevron', 14), h('a', { onclick: () => { currentGroup = g.id; app.render(); } }, g.name)]));

  const groupCard = (g) => {
    const count = allHosts.filter((x) => x.groupId === g.id).length;
    return h('div.card.group-card', { onclick: () => { currentGroup = g.id; app.render(); } },
      h('div.card-ico', icon('folder')), h('div.card-main', h('div.card-title', g.name), h('div.card-sub', `${count} host${count === 1 ? '' : 's'}`)),
      g.teamId ? h('span.badge', 'team') : null,
      h('div.card-actions', iconBtn('edit', 'Edit group', (e) => { e.stopPropagation(); editGroup(g); }), iconBtn('trash', 'Delete group', async (e) => { e.stopPropagation(); if (await confirmDlg('Delete group', `Delete “${g.name}”? Hosts inside move to the parent.`, 'Delete', true)) { list('hosts').filter((x) => x.groupId === g.id).forEach((x) => put('hosts', { ...x, groupId: g.parentId || '' })); remove('groups', g.id); } })));
  };
  const hostCard = (x) => {
    const e = effectiveHost(x);
    const live = app.sessionsFor(x.id);
    return h('div.card.host-card', { onclick: () => app.openTerminal(x), style: { '--hc': x.color || 'transparent' } },
      h('div.card-ico' + (live ? '.live' : ''), icon('server')),
      h('div.card-main', h('div.card-title', hostTitle(x)), h('div.card-sub', `${e.protocol === 'telnet' ? 'telnet' : 'ssh'}, ${e.username || get('identities', e.identityId)?.username || '?'}@${x.address}${e.port && e.port !== 22 ? ':' + e.port : ''}${e.jumpId ? ' · via jump' : ''}`),
        (x.tags || []).length ? h('div.tags', x.tags.map((t) => h('span.tag', t))) : null),
      x.teamId ? h('span.badge', store.teams[x.teamId]?.name || 'team') : null,
      h('div.card-actions',
        iconBtn('gauge', 'Dashboard', (ev) => { ev.stopPropagation(); app.openDashboard(x); }),
        iconBtn('sftp', 'SFTP', (ev) => { ev.stopPropagation(); app.openSftp(x); }),
        iconBtn('edit', 'Edit', (ev) => { ev.stopPropagation(); editHost(x); }),
        iconBtn('more', 'More', (ev) => { ev.stopPropagation(); hostMenu(app, x, ev.currentTarget); })));
  };

  if (!allHosts.length && !groups.length) {
    return h('div.view.welcome',
      h('div.welcome-card',
        h('div.logo.big', icon('terminal', 30)),
        h('h2', 'Connect to your first server'),
        h('p.muted', 'Type your server like ubuntu@your-server-ip and press Enter. You will be asked for the password.'),
        quickBar(app, true),
        h('div.or', h('span', 'or')),
        btn('Add a server step by step', () => editHost(), 'big', 'plus'),
        h('div.steps',
          h('div', h('b', '1'), h('span', 'Enter the server address and username')),
          h('div', h('b', '2'), h('span', 'Pick Password or SSH key')),
          h('div', h('b', '3'), h('span', 'Click Save & connect'))),
        h('button.link', { onclick: importSshConfig }, 'Already use SSH on this PC? Import from ~/.ssh/config')));
  }

  return h('div.view',
    h('div.view-head', h('h2', 'Servers'), h('div.row',
      iconBtn('more', 'More: new folder, import', (e) => app.popMenu(e.currentTarget, [['New folder', () => editGroup()], ['Import from ~/.ssh/config', importSshConfig]])),
      btn('Add server', () => editHost(), 'primary', 'plus'))),
    quickBar(app),
    allHosts.length > 6 ? search : null,
    tags.length ? h('div.tag-filter', tags.map((t) => h('button.tag' + (tagFilter === t ? '.on' : ''), { onclick: () => { tagFilter = tagFilter === t ? null : t; app.render(); } }, t))) : null,
    searching ? null : crumbs,
    h('div.cards', subGroups.map(groupCard), hosts.map(hostCard)),
    !hosts.length && !subGroups.length ? h('div.empty', allHosts.length ? 'No matching servers' : h('div', h('p', 'This folder is empty.'), btn('Add server', () => editHost(), 'primary', 'plus'))) : null,
  );
}

async function hostMenu(app, x, anchor) {
  const items = [
    ['Connect', () => app.openTerminal(x)], ['Dashboard', () => app.openDashboard(x)], ['AI agent', () => app.openAgent(x)], ['Open SFTP', () => app.openSftp(x)],
    ['Duplicate', () => { const { id, teamId, ...rest } = x; put('hosts', { ...rest, label: (x.label || x.address) + ' copy' }, teamId); }],
    ['Copy ssh command', () => { const e = effectiveHost(x); navigator.clipboard?.writeText(`ssh ${e.port && e.port != 22 ? `-p ${e.port} ` : ''}${e.username ? e.username + '@' : ''}${x.address}`); toast('Copied'); }],
    ['Delete', async () => { if (await confirmDlg('Delete host', `Delete ${hostTitle(x)}?`, 'Delete', true)) remove('hosts', x.id); }],
  ];
  app.popMenu(anchor, items);
}
