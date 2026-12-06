import { h, icon, btn, iconBtn, modal, form, toast, confirmDlg, promptDlg } from './dom.js';
import { store, list, get, put, remove, hostTitle, groupChain, effectiveHost } from '../vault.js';
import { native } from '../transport.js';

const COLORS = ['', '#5eead4', '#7aa2f7', '#bb9af7', '#f7768e', '#e0af68', '#9ece6a', '#ff9e64'];
let currentGroup = null, query = '', tagFilter = null;

export const vaultOptions = () => [{ value: '', label: 'Personal vault' }, ...Object.values(store.teams).map((t) => ({ value: t.id, label: `Team: ${t.name}` }))];
const groupOptions = (exclude) => [{ value: '', label: '— none —' }, ...list('groups').filter((g) => g.id !== exclude).map((g) => ({ value: g.id, label: groupChain(g.id).map((x) => x.name).join(' / ') }))];
const identityOptions = () => [{ value: '', label: '— none —' }, ...list('identities').map((i) => ({ value: i.id, label: `${i.label || i.username}${i.teamId ? ' (team)' : ''}` }))];
const keyOptions = () => [{ value: '', label: '— none —' }, ...list('keys').map((k) => ({ value: k.id, label: `${k.label}${k.teamId ? ' (team)' : ''}` }))];
const hostOptions = (exclude) => [{ value: '', label: '— direct —' }, ...list('hosts').filter((x) => x.id !== exclude).map((x) => ({ value: x.id, label: hostTitle(x) }))];
const snippetOptions = () => [{ value: '', label: '— none —' }, ...list('snippets').map((s) => ({ value: s.id, label: s.name }))];

export async function editHost(host = {}, defaults = {}) {
  host = { port: '', protocol: 'ssh', groupId: currentGroup || '', ...defaults, ...host };
  const f = form([
    { type: 'section', label: 'Address' },
    { key: 'label', label: 'Label', placeholder: 'Production web' },
    { key: 'address', label: 'Hostname or IP', placeholder: 'server.example.com' },
    { key: 'port', label: 'Port', type: 'number', placeholder: 'default (22 / 23)' },
    { key: 'protocol', label: 'Protocol', type: 'select', options: [{ value: 'ssh', label: 'SSH' }, ...(native.kind === 'electron' || native.kind === 'web' ? [{ value: 'telnet', label: 'Telnet' }] : [])] },
    { key: 'groupId', label: 'Group', type: 'select', options: () => groupOptions() },
    { key: 'tags', label: 'Tags', type: 'tags', placeholder: 'prod, web' },
    { key: 'color', label: 'Color', type: 'select', options: COLORS.map((c, i) => ({ value: c, label: ['None', 'Teal', 'Blue', 'Purple', 'Red', 'Amber', 'Green', 'Orange'][i] })) },
    { type: 'section', label: 'Credentials' },
    { key: 'identityId', label: 'Identity', type: 'select', options: identityOptions, hint: 'Reusable username + password/key. Fields below override it.' },
    { key: 'username', label: 'Username', placeholder: 'root' },
    { key: 'password', label: 'Password', type: 'password' },
    { key: 'keyId', label: 'SSH key', type: 'select', options: keyOptions },
    { key: 'agentForward', label: 'Agent forwarding', type: 'checkbox', hint: 'Desktop: uses your local ssh-agent / Pageant' },
    { key: 'useAgent', label: 'Authenticate with local ssh-agent', type: 'checkbox' },
    { type: 'section', label: 'Advanced' },
    { key: 'jumpId', label: 'Jump host (proxy)', type: 'select', options: () => hostOptions(host.id), hint: 'Chains automatically if the jump host has its own jump host' },
    { key: 'startupSnippetId', label: 'Startup snippet', type: 'select', options: snippetOptions },
    { key: 'env', label: 'Environment variables', type: 'textarea', rows: 2, mono: true, placeholder: 'LANG=en_US.UTF-8' },
    { key: 'teamId', label: 'Vault', type: 'select', options: vaultOptions, show: () => Object.keys(store.teams).length > 0 },
  ], host);
  const r = await modal(host.id ? 'Edit host' : 'New host', f.el, [
    { label: 'Cancel', value: null },
    { label: 'Save', cls: 'primary', onClick: () => { const v = f.read(); if (!v.address) { toast('Hostname is required', 'error'); return false; } return v; } },
  ]);
  if (!r) return null;
  if (r.teamId && r.teamId !== host.teamId) await shareDeps(r, r.teamId);
  return put('hosts', r, r.teamId || '');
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

export function hostsView(app) {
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
  const crumbs = h('div.crumbs', h('a', { onclick: () => { currentGroup = null; app.render(); } }, 'All hosts'),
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
        iconBtn('sftp', 'SFTP', (ev) => { ev.stopPropagation(); app.openSftp(x); }),
        iconBtn('edit', 'Edit', (ev) => { ev.stopPropagation(); editHost(x); }),
        iconBtn('more', 'More', (ev) => { ev.stopPropagation(); hostMenu(app, x, ev.currentTarget); })));
  };

  return h('div.view',
    h('div.view-head', h('h2', 'Hosts'), h('div.row',
      btn('Group', () => editGroup(), '', 'folder'), btn('Import', importSshConfig, 'hide-sm', 'download'), btn('New host', () => editHost(), 'primary', 'plus'))),
    search,
    tags.length ? h('div.tag-filter', tags.map((t) => h('button.tag' + (tagFilter === t ? '.on' : ''), { onclick: () => { tagFilter = tagFilter === t ? null : t; app.render(); } }, t))) : null,
    searching ? null : crumbs,
    h('div.cards', subGroups.map(groupCard), hosts.map(hostCard)),
    !hosts.length && !subGroups.length ? h('div.empty', allHosts.length ? 'No matching hosts' : h('div', h('p', 'No hosts yet.'), btn('Add your first host', () => editHost(), 'primary', 'plus'))) : null,
  );
}

async function hostMenu(app, x, anchor) {
  const items = [
    ['Connect', () => app.openTerminal(x)], ['Open SFTP', () => app.openSftp(x)],
    ['Duplicate', () => { const { id, teamId, ...rest } = x; put('hosts', { ...rest, label: (x.label || x.address) + ' copy' }, teamId); }],
    ['Copy ssh command', () => { const e = effectiveHost(x); navigator.clipboard?.writeText(`ssh ${e.port && e.port != 22 ? `-p ${e.port} ` : ''}${e.username ? e.username + '@' : ''}${x.address}`); toast('Copied'); }],
    ['Delete', async () => { if (await confirmDlg('Delete host', `Delete ${hostTitle(x)}?`, 'Delete', true)) remove('hosts', x.id); }],
  ];
  app.popMenu(anchor, items);
}
