import { h, icon, btn, iconBtn, modal, form, toast, confirmDlg, promptDlg, copyText, fmtDate, fmtBytes } from './dom.js';
import { store, saveSettings, changeMasterPassword, enableDeviceUnlock, lockVault, wipeVault, list, put, COLLECTIONS, persist, emit } from '../vault.js';
import { THEMES } from '../themes.js';
import { listLogs, readLog, deleteLog, clearLogs, flushAllRecorders } from '../logs.js';
import * as sync from '../sync.js';
import { Terminal } from '@xterm/xterm';
import { termOptions } from '../terminal.js';
import { native } from '../transport.js';
import { toastErr } from '../connect.js';
import * as ai from '../ai.js';

// ------------------- Logs -------------------
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '').replace(/\r/g, '');

export function logsView(app) {
  const wrap = h('div.table', h('div.empty.small', 'Loading…'));
  flushAllRecorders().then(listLogs).then((logs) => {
    wrap.replaceChildren(...(logs.length ? logs.map((l) => h('div.trow', h('span', l.host), h('span.muted', fmtDate(l.start)), h('span.muted', fmtBytes(l.size)),
      h('div.row', iconBtn('sparkle', 'Summarize with AI', () => askLogs([l])), iconBtn('eye', 'View', () => viewLog(l)), iconBtn('download', 'Export', () => exportLog(l)), iconBtn('trash', 'Delete', async () => { await deleteLog(l.id); app.render(); }))))
      : [h('div.empty', store.settings.recordSessions ? 'Sessions you open are recorded here (encrypted, on this device only).' : 'Session recording is off. Enable it in Settings.')]));
  });
  return h('div.view', h('div.view-head', h('h2', 'Session logs'), h('div.row', btn('Ask AI about my sessions', () => askLogsDialog(), 'primary', 'sparkle'), btn('Clear all', async () => { if (await confirmDlg('Clear logs', 'Delete all session recordings on this device?', 'Delete', true)) { await clearLogs(); app.render(); } }, 'danger', 'trash'))), wrap);
}
/** Pick logs by server and time range, then ask a question (or just summarise). */
async function askLogsDialog() {
  await flushAllRecorders(); // include sessions that are still open
  const logs = await listLogs();
  if (!logs.length) return toast('No session logs yet', 'error');
  const hosts = [...new Set(logs.map((l) => l.host))];
  const hostSel = h('select.input', h('option', { value: '' }, 'All servers'), hosts.map((x) => h('option', { value: x }, x)));
  const range = h('select.input', [['1', 'Last 24 hours'], ['7', 'Last 7 days'], ['30', 'Last 30 days']].map(([v, t]) => h('option', { value: v }, t)));
  const question = h('input.input', { placeholder: 'e.g. What did I change on the server yesterday? (empty = summary)' });
  const r = await modal('Ask AI about my sessions', h('div', h('div.row', h('label.field', h('span', 'Server'), hostSel), h('label.field', h('span', 'Time'), range)), h('label.field', h('span', 'Question'), question)),
    [{ label: 'Cancel', value: null }, { label: 'Ask', cls: 'primary', onClick: () => ({ host: hostSel.value, days: Number(range.value), q: question.value.trim() }) }]);
  if (!r) return;
  const since = Date.now() - r.days * 86400000;
  const pick = logs.filter((l) => l.start >= since && (!r.host || l.host === r.host));
  if (!pick.length) return toast('No sessions in that range', 'error');
  askLogs(pick, r.q);
}

async function askLogs(pick, question) {
  if (!ai.aiReady()) return toast('Add your AI key in Settings → AI assistant', 'error');
  const out = h('div.ai-out', h('div.row', h('div.spinner.small'), h('span.muted', `Reading ${pick.length} session(s)…`)));
  modal(question ? 'Answer' : 'Session summary', out, [], { wide: true });
  try {
    const parts = [];
    for (const l of pick.slice(0, 25)) parts.push(`=== ${l.host} · ${fmtDate(l.start)} ===\n${stripAnsi(await readLog(l.id)).slice(-8000)}`);
    out.textContent = await ai.summarize(parts.join('\n\n'), question);
  } catch (e) { out.textContent = e.message; }
}

async function viewLog(l) {
  const el = h('div.log-view');
  modal(`${l.host} — ${fmtDate(l.start)}`, el, [], { wide: true });
  const t = new Terminal({ ...termOptions(), disableStdin: true, scrollback: 100000 });
  t.open(el); t.write(await readLog(l.id));
}
async function exportLog(l) {
  const text = stripAnsi(await readLog(l.id));
  const name = `${l.host.replace(/[^\w.-]+/g, '_')}-${new Date(l.start).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`;
  if (native.kind === 'electron') return native.call('saveText', { name, text });
  if (native.kind === 'android') { const p = await native.call('saveTextToDevice', name, text); return toast(`Saved to ${p}`); }
  const a = h('a', { href: URL.createObjectURL(new Blob([text])), download: name }); a.click();
}

// ------------------- Settings -------------------
export function settingsView(app) {
  const s = store.settings;
  const swatches = h('div.themes', Object.entries(THEMES).map(([id, t]) => h('button.theme-swatch' + (s.theme === id ? '.on' : ''), {
    style: { background: t.background, color: t.foreground }, onclick: () => { saveSettings({ theme: id }); app.applySettings(); app.render(); },
  }, h('span', t.name), h('div.sw', [t.red, t.green, t.yellow, t.blue, t.magenta, t.cyan].map((c) => h('i', { style: { background: c } }))))));

  const term = form([
    { key: 'fontSize', label: 'Font size', type: 'number' },
    { key: 'fontFamily', label: 'Font family' },
    { key: 'cursorStyle', label: 'Cursor', type: 'select', options: [{ value: 'block', label: 'Block' }, { value: 'bar', label: 'Bar' }, { value: 'underline', label: 'Underline' }] },
    { key: 'cursorBlink', label: 'Blinking cursor', type: 'checkbox' },
    { key: 'scrollback', label: 'Scrollback lines', type: 'number' },
    { key: 'copyOnSelect', label: 'Copy on select', type: 'checkbox' },
    { key: 'bell', label: 'Visual bell', type: 'checkbox' },
    { key: 'autocomplete', label: 'Autocomplete from history & snippets', type: 'checkbox', hint: 'Ctrl+Space or tap a suggestion to accept' },
    { key: 'dangerGuard', label: 'Warn before risky commands', type: 'checkbox', hint: 'Asks before rm -rf, docker volume rm, stopping SSH, firewall resets…' },
    { key: 'keepalive', label: 'Keepalive interval (seconds)', type: 'number' },
    { key: 'recordSessions', label: 'Record sessions to logs', type: 'checkbox' },
  ], s);
  const aiForm = form([
    { key: 'provider', label: 'Provider', type: 'select', options: [{ value: 'anthropic', label: 'Anthropic (Claude)' }, { value: 'openai', label: 'OpenAI-compatible (OpenAI, Groq, Ollama, OpenRouter…)' }] },
    { key: 'apiKey', label: 'API key', type: 'password' },
    { key: 'model', label: 'Model', placeholder: 'claude-sonnet-5-5 / gpt-4o-mini / llama3' },
    { key: 'baseUrl', label: 'Base URL', show: (v) => v.provider !== 'anthropic' },
    { key: 'aiAutocomplete', label: 'AI autocomplete when history has no match', type: 'checkbox' },
  ], { ...s.ai, aiAutocomplete: s.aiAutocomplete });
  const sec = form([
    { key: 'autoLockMin', label: 'Auto-lock after minutes idle (0 = never)', type: 'number' },
    { key: 'deviceUnlock', label: 'Stay unlocked on this device (key kept in OS keychain)', type: 'checkbox' },
  ], { ...s, deviceUnlock: !!localStorage.getItem('zt.deviceUnlock') });

  const save = async () => {
    const t = term.read(); const a = aiForm.read(); const x = sec.read();
    saveSettings({ ...Object.fromEntries(Object.keys(t).filter((k) => k in s).map((k) => [k, t[k]])), autoLockMin: x.autoLockMin, aiAutocomplete: a.aiAutocomplete, ai: { provider: a.provider, apiKey: a.apiKey, model: a.model, baseUrl: a.baseUrl } });
    if (x.deviceUnlock !== !!localStorage.getItem('zt.deviceUnlock')) { const ok = await enableDeviceUnlock(x.deviceUnlock); if (x.deviceUnlock && !ok) toast('This device has no OS keychain available; you will still need your master password', 'warn', 5000); }
    app.applySettings(); toast('Settings saved');
  };

  return h('div.view.settings',
    h('div.view-head', h('h2', 'Settings'), btn('Save', save, 'primary', 'check')),
    h('section', h('h3', 'Theme'), swatches),
    h('section', h('h3', 'Terminal'), term.el),
    h('section', h('h3', icon('sparkle', 16), ' AI assistant'), h('p.muted.small', 'Uses your own API key. Ctrl+Shift+I in a terminal turns plain English into a command; Explain reads the selected output.'), aiForm.el),
    native.kind === 'electron' ? displaySection() : null,
    h('section', h('h3', 'Security'), sec.el, h('div.row.wrap',
      btn('Change master password', async () => {
        const p1 = await promptDlg('New master password', 'Password', '', { type: 'password' }); if (!p1) return;
        if (p1.length < 8) return toast('Use at least 8 characters', 'error');
        const p2 = await promptDlg('Confirm', 'Repeat password', '', { type: 'password' }); if (p1 !== p2) return toast('Passwords do not match', 'error');
        await changeMasterPassword(p1); toast('Master password changed');
      }, '', 'lock'),
      btn('Lock now', () => lockVault(), '', 'lock'),
      btn('Export backup', exportBackup, '', 'download'), btn('Import backup', importBackup, '', 'upload'),
      btn('Erase this device', async () => { if (await confirmDlg('Erase vault', 'Delete every host, key and setting stored on this device? Synced data stays on your server.', 'Erase', true)) wipeVault(); }, 'danger', 'trash'))),
    h('section', h('h3', 'About'), h('p.muted.small', `ZealTerm 1.0 · ${native.kind} build. SSH, SFTP, port forwarding, snippets, encrypted vault, E2E sync, team vaults, live session sharing and AI — self-hosted.`)),
  );
}

function displaySection() {
  const cb = h('input', { type: 'checkbox', disabled: true });
  native.call('getAppConfig').then((c) => { cb.checked = !!c.hardwareAcceleration; cb.disabled = false; }).catch(() => {});
  return h('section', h('h3', 'Display'),
    h('label.field.check', cb, h('span', 'Use GPU (hardware acceleration)'),
      h('small.muted', 'Turn off if the window looks blurry, doubled or flickers (common on Windows with two monitors). Off by default on Windows. The app restarts to apply.')),
    btn('Apply & restart', async () => { await native.call('setAppConfig', { hardwareAcceleration: cb.checked }); }, '', 'refresh'));
}

async function exportBackup() {
  if (!(await confirmDlg('Export backup', 'The file contains your hosts, passwords and private keys in plain JSON. Store it somewhere safe.', 'Export'))) return;
  const text = JSON.stringify({ zealterm: 1, data: store.data, exported: Date.now() }, null, 2);
  const name = `zealterm-backup-${new Date().toISOString().slice(0, 10)}.json`;
  if (native.kind === 'electron') return native.call('saveText', { name, text });
  if (native.kind === 'android') return toast(`Saved to ${await native.call('saveTextToDevice', name, text)}`);
  const a = h('a', { href: URL.createObjectURL(new Blob([text])), download: name }); a.click();
}
function importBackup() {
  const inp = h('input', { type: 'file', accept: '.json', onchange: async () => {
    try {
      const j = JSON.parse(await inp.files[0].text());
      if (!j.data) throw new Error('Not a ZealTerm backup');
      let n = 0;
      for (const c of COLLECTIONS) for (const it of Object.values(j.data[c] || {})) if (!it.del) { put(c, it, ''); n++; }
      toast(`Imported ${n} items`);
    } catch (e) { toastErr(e); }
  } });
  inp.click();
}

// ------------------- Teams & Sync -------------------
export function teamsView(app) {
  const acc = store.account;
  const join = h('section', h('h3', icon('share', 16), ' Join a shared session'), h('p.muted.small', 'Paste the code a teammate gave you to watch (or co-drive) their terminal.'),
    h('div.row', (() => { const i = h('input.input', { placeholder: 'zt1.…' }); return [i, btn('Join', () => i.value && app.joinShared(i.value), 'primary')]; })()));

  if (!acc || !acc.token) {
    const f = form([
      { key: 'server', label: 'Sync server URL', placeholder: 'https://sync.yourdomain.com' },
      { key: 'email', label: 'Email', type: 'email' },
      { key: 'password', label: 'Account password', type: 'password', hint: 'Your vault is encrypted with a key derived from this password before upload. The server never sees it.' },
      { key: 'signupCode', label: 'Signup code (only when creating an account, if your server requires one)' },
    ], { server: acc?.server || localStorage.getItem('zt.lastServer') || '', email: acc?.email || '' });
    const go = async (fn) => {
      const v = f.read(); if (!v.server || !v.email || !v.password) return toast('Fill server, email and password', 'error');
      localStorage.setItem('zt.lastServer', v.server);
      try { toast('Working… (deriving keys)'); await fn(v); toast('Signed in, vault synced'); app.render(); } catch (e) { toastErr(e); }
    };
    return h('div.view', h('div.view-head', h('h2', 'Sync & Teams')),
      h('section', h('h3', icon('cloud', 16), ' Sign in to your sync server'), h('p.muted.small', 'Sync hosts, keys and snippets across your PC and phone, share vaults with a team and share live sessions. Run the included server on your own VM.'), f.el,
        h('div.row', btn('Sign in', () => go((v) => sync.login(v.server, v.email, v.password)), 'primary'), btn('Create account', () => go((v) => sync.register(v.server, v.email, v.password, v.signupCode))))),
      join);
  }

  const st = sync.syncState;
  const fpEl = h('code', '…'); sync.myFingerprint().then((fp) => { fpEl.textContent = fp; });
  const teams = Object.values(store.teams);
  return h('div.view', h('div.view-head', h('h2', 'Sync & Teams'), h('div.row', btn('Sync now', () => sync.syncNow().then(() => app.render()), '', 'refresh'), btn('Sign out', async () => { await sync.logout(); app.render(); }))),
    h('section', h('div.kv', h('span', 'Account'), h('b', acc.email), h('span', 'Server'), h('span', acc.server), h('span', 'Status'), h('span.sync-' + st.status, st.status === 'error' ? `Error: ${st.error}` : st.status === 'ok' ? `Synced ${fmtDate(st.last)}` : st.status),
      h('span', 'Your key fingerprint'), fpEl), h('small.muted', 'Teammates should check this fingerprint when they add you.')),
    h('section', h('div.view-head', h('h3', icon('users', 16), ' Teams'), btn('New team', async () => { const n = await promptDlg('New team', 'Team name'); if (n) { try { await sync.createTeam(n); app.render(); } catch (e) { toastErr(e); } } }, 'primary', 'plus')),
      teams.length ? teams.map((t) => teamCard(app, t)) : h('p.muted', 'Create a team to share hosts, keys, identities, snippets and port-forwarding rules. Pick the team as the “Vault” when editing an item.')),
    join);
}

function teamCard(app, t) {
  const owner = t.role === 'owner';
  const counts = ['hosts', 'keys', 'snippets'].map((c) => `${Object.values(t.data?.[c] || {}).filter((x) => !x.del).length} ${c}`).join(' · ');
  return h('div.team-card',
    h('div.team-head', h('div', h('b', t.name), h('div.muted.small', `${t.role} · ${counts}`)), h('div.row',
      owner ? btn('Add member', async () => {
        const email = await promptDlg('Add member', 'Their account email'); if (!email) return;
        try {
          const u = await sync.lookupUser(email);
          const ok = await modal('Confirm member key', h('div', h('p', `Ask ${email} to read you their key fingerprint (Sync & Teams page). It should match:`), h('code.fp', u.fingerprint)), [{ label: 'Cancel', value: false }, { label: 'It matches — add', value: true, cls: 'primary' }]);
          if (ok) { await sync.addMember(t.id, u); toast('Member added'); app.render(); }
        } catch (e) { toastErr(e); }
      }, '', 'plus') : null,
      owner ? btn('Delete', async () => { if (await confirmDlg('Delete team', `Delete ${t.name} and its shared vault for everyone?`, 'Delete', true)) { await sync.deleteTeam(t.id).catch(toastErr); app.render(); } }, 'danger')
        : btn('Leave', async () => { if (await confirmDlg('Leave team', `Leave ${t.name}?`, 'Leave', true)) { await sync.leaveTeam(t.id).catch(toastErr); app.render(); } }))),
    h('div.members', (t.members || []).map((m) => h('div.member', icon('users', 14), h('span', m.email), h('span.pill', m.role),
      owner && m.userId !== store.account.userId ? iconBtn('x', 'Remove (rotates team key)', async () => { if (await confirmDlg('Remove member', `Remove ${m.email}? The team key is rotated so they can't read future changes.`, 'Remove', true)) { await sync.removeMember(t.id, m.userId).catch(toastErr); app.render(); } }) : null))));
}
