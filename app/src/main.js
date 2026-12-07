import '@xterm/xterm/css/xterm.css';
import { h, icon, btn, iconBtn, toast, modal, clear } from './ui/dom.js';
import { store, hasVault, createVault, unlockVault, tryDeviceUnlock, onChange, list, get, hostTitle, lockVault, persistNow, flushPersist } from './vault.js';
import { flushAllRecorders } from './logs.js';
import { native, isMobileDevice } from './transport.js';
import { TermSession, frequentFor } from './terminal.js';
import { SftpSession } from './sftp.js';
import { DashboardSession } from './dashboard.js';
import { AgentSession } from './agent.js';
import { hostsView } from './ui/hosts.js';
import { keychainView, snippetsView, forwardsView, knownHostsView, startRule, resolveSnippet } from './ui/vaultviews.js';
import { logsView, settingsView, teamsView } from './ui/system.js';
import { ShareHost, GuestBackend } from './share.js';
import { syncNow, syncState } from './sync.js';
import { toastErr } from './connect.js';

const NAV = [
  ['hosts', 'Servers', 'server', hostsView], ['keychain', 'Keys & logins', 'key', keychainView], ['snippets', 'Saved commands', 'code', snippetsView],
  ['teams', 'Sync & Teams', 'users', teamsView], ['settings', 'Settings', 'gear', settingsView],
  ['forwards', 'Port forwarding', 'plug', forwardsView], ['known', 'Trusted servers', 'shield', knownHostsView], ['logs', 'Session logs', 'log', logsView],
];
const MOBILE_NAV = ['hosts', 'keychain', 'snippets', 'teams', 'more'];

const app = {
  view: 'hosts', tabs: [], active: null /* tab id or null = vault */, split: false, broadcast: false,

  // ---------- sessions ----------
  sessionsFor(hostId) { return this.tabs.some((t) => t.host?.id === hostId && t.kind === 'term'); },
  activeTab() { return this.tabs.find((t) => t.id === this.active); },
  activeTerminal() { const t = this.activeTab(); return t && (t.kind === 'term' || t.kind === 'shared') ? t.session : this.tabs.filter((x) => x.kind === 'term').at(-1)?.session; },

  addTab(kind, session, host) {
    const tab = { id: session.id, kind, session, host, title: session.title };
    this.tabs.push(tab);
    session.onCloseRequest = () => this.closeTab(tab.id);
    if (kind === 'term' || kind === 'shared') {
      session.onInput = (d, from) => { if (this.broadcast) for (const t of this.tabs) if (t.kind === 'term' && t.session !== from && t.session.state === 'connected') t.session.send(d); };
      session.on('status', () => this.renderTabs());
    }
    this.active = tab.id;
    this.render();
    session.start();
    return session;
  },
  openTerminal(host) { return this.addTab('term', new TermSession(host), host); },
  openSftp(host) { return this.addTab('sftp', new SftpSession(host), host); },
  openAgent(host, goal) { return this.addTab('agent', new AgentSession(host, this, { goal }), host); },
  openDashboard(host) {
    const existing = this.tabs.find((t) => t.kind === 'dash' && t.host?.id === host.id && host.id);
    if (existing) return this.selectTab(existing.id);
    return this.addTab('dash', new DashboardSession(host, this), host);
  },
  joinShared(code) {
    try { const b = new GuestBackend(code); return this.addTab('shared', new TermSession({ address: 'shared' }, { backend: b, title: 'Shared session' }), null); }
    catch (e) { toastErr(e); }
  },
  async closeTab(id) {
    const i = this.tabs.findIndex((t) => t.id === id); if (i < 0) return;
    const [t] = this.tabs.splice(i, 1);
    await t.session.dispose();
    if (this.active === id) this.active = this.tabs[Math.min(i, this.tabs.length - 1)]?.id || null;
    this.render();
  },
  selectTab(id) { this.active = id; this.render(); },

  applySettings() { for (const t of this.tabs) if (t.kind === 'term' || t.kind === 'shared') t.session.applySettings(); document.documentElement.dataset.theme = store.settings.theme === 'paper' ? 'light' : 'dark'; },

  popMenu(anchor, items) {
    document.querySelector('.popmenu')?.remove();
    const r = anchor.getBoundingClientRect();
    const m = h('div.popmenu', items.filter(Boolean).map(([label, fn]) => fn ? h('button', { onclick: () => { m.remove(); fn(); } }, label) : h('div.popmenu-head', label)));
    document.body.appendChild(m);
    const mw = m.offsetWidth, mh = m.offsetHeight;
    m.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.right - mw)) + 'px';
    m.style.top = (r.bottom + mh + 8 > innerHeight ? r.top - mh - 4 : r.bottom + 4) + 'px';
    setTimeout(() => document.addEventListener('pointerdown', function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('pointerdown', off); } }));
  },

  // ---------- terminal toolbar ----------
  sessionTools(tab) {
    const s = tab.session;
    const term = tab.kind === 'term' || tab.kind === 'shared';
    const share = async () => {
      if (s.share?.active) {
        const allow = h('input', { type: 'checkbox', checked: s.share.allowInput, onchange: () => s.share.setAllowInput(allow.checked) });
        const r = await modal('Session shared', h('div', h('p.muted', `${s.share.guests} viewer(s) connected.`), h('code.fp.copyable', { onclick: () => navigator.clipboard.writeText(s.share.code).then(() => toast('Copied')) }, s.share.code), h('label.field.check', allow, h('span', 'Let viewers type'))),
          [{ label: 'Stop sharing', value: 'stop', cls: 'danger' }, { label: 'Done', value: null, cls: 'primary' }]);
        if (r === 'stop') { s.share.stop(); this.renderTabs(); }
        return;
      }
      const allow = h('input', { type: 'checkbox' });
      const ok = await modal('Share this session live', h('div', h('p.muted', 'Viewers see your terminal in real time. Traffic is end-to-end encrypted; the key is inside the code.'), h('label.field.check', allow, h('span', 'Let viewers type'))), [{ label: 'Cancel', value: false }, { label: 'Start sharing', value: true, cls: 'primary' }]);
      if (!ok) return;
      try {
        s.share = new ShareHost(s, { allowInput: allow.checked }); s.share.onChange = () => this.renderTabs();
        const code = await s.share.start();
        navigator.clipboard?.writeText(code).catch(() => {});
        modal('Share code (copied)', h('div', h('p.muted', 'Send this code to a teammate. They open Sync & Teams → Join a shared session.'), h('code.fp', code)), [{ label: 'Done', value: true, cls: 'primary' }]);
        this.renderTabs();
      } catch (e) { s.share = null; toastErr(e); }
    };
    const snippetsMenu = (anchor) => {
      const freq = tab.host ? frequentFor(tab.host, 5) : [];
      this.popMenu(anchor, [
        ...(freq.length ? [['★ Often used here', null], ...freq.map((f) => [`  ${f.cmd.length > 48 ? f.cmd.slice(0, 45) + '…' : f.cmd}`, () => s.runCommand(f.cmd)])] : []),
        ...(list('snippets').length ? [['Saved commands', null]] : []),
        ...list('snippets').map((sn) => [`  ${sn.name}`, async () => { const sc = await resolveSnippet(sn); if (sc != null) { if (sc.includes('\n')) s.send(sc.replace(/\n/g, '\r') + '\r'); else s.runCommand(sc); } s.focus(); }]),
        [list('snippets').length ? 'Manage saved commands…' : 'No saved commands yet: create one', () => { this.active = null; this.view = 'snippets'; this.render(); }],
      ]);
    };
    return [
      tab.host && tab.kind !== 'dash' && tab.kind !== 'agent' ? iconBtn('gauge', 'Server dashboard', () => this.openDashboard(tab.host)) : null,
      tab.host && tab.kind !== 'agent' ? iconBtn('robot', 'AI agent: give it a task', () => this.openAgent(tab.host)) : null,
      term && tab.host ? iconBtn('sftp', 'Open SFTP for this host', () => this.openSftp(tab.host)) : null,
      term && tab.kind === 'term' ? iconBtn('code', 'Snippets', (e) => snippetsMenu(e.currentTarget)) : null,
      term ? iconBtn('sparkle', 'AI command (Ctrl+Shift+I)', () => s.aiCommand()) : null,
      term ? iconBtn('bolt', 'Fix the last error', () => s.openFix()) : null,
      term ? iconBtn('search', 'Search (Ctrl+Shift+F)', () => s.toggleSearch(true)) : null,
      tab.kind === 'term' ? iconBtn('share', s.share?.active ? `Sharing (${s.share.guests} viewers)` : 'Share session live', share, s.share?.active ? 'on' : '') : null,
    ];
  },

  // ---------- rendering ----------
  render() {
    if (!store.unlocked) return;
    const mobile = isMobileDevice();
    document.body.classList.toggle('mobile', mobile);
    const root = document.getElementById('app');
    if (!this.shell || this.shell.mobile !== mobile) this.buildShell(root, mobile);
    this.renderTabs();
    this.renderWorkspace();
    this.renderView();
  },

  buildShell(root, mobile) {
    clear(root);
    this.viewEl = h('div.content');
    this.workEl = h('div.workspace');
    this.tabsEl = h('div.tabs');
    this.navEl = h('nav.sidebar');
    if (mobile) {
      this.mobileBar = h('div.mobile-sessbar');
      root.append(h('div.shell.m', this.viewEl, this.workEl, this.mobileBar, this.navEl));
    } else {
      root.append(h('div.shell', this.navEl, h('div.main', h('div.topbar', this.tabsEl), this.viewEl, this.workEl)));
    }
    this.shell = { mobile };
  },

  renderNav() {
    const mobile = this.shell.mobile;
    const syncDot = store.account?.token ? h('span.sync-dot.' + syncState.status, { title: `Sync: ${syncState.status}` }) : null;
    if (mobile) {
      const items = MOBILE_NAV.map((id) => {
        if (id === 'more') return h('button' + (['known', 'logs', 'forwards', 'settings'].includes(this.view) && !this.active ? '.on' : ''), { onclick: (e) => this.popMenu(e.currentTarget, NAV.filter((n) => !MOBILE_NAV.includes(n[0])).map(([vid, label]) => [label, () => { this.active = null; this.view = vid; this.render(); }]).concat([['Lock vault', () => lockVault()]])) }, icon('menu'), h('span', 'More'));
        const [vid, label, ico] = NAV.find((n) => n[0] === id);
        return h('button' + (this.view === vid && !this.active ? '.on' : ''), { onclick: () => { this.active = null; this.view = vid; this.render(); } }, icon(ico), h('span', { hosts: 'Servers', keychain: 'Keys', snippets: 'Commands', teams: 'Sync' }[vid] || label));
      });
      this.navEl.replaceChildren(...items);
      return;
    }
    const navBtn = ([vid, label, ico]) => h('button.nav' + (this.view === vid && !this.active ? '.on' : ''), { onclick: () => { this.active = null; this.view = vid; this.render(); } }, icon(ico), h('span', label));
    this.navEl.replaceChildren(
      h('div.brand', h('div.logo', icon('terminal', 20)), h('b', 'ZealTerm'), syncDot),
      ...NAV.slice(0, 5).map(navBtn),
      h('div.nav-head', 'Advanced'),
      ...NAV.slice(5).map(navBtn),
      h('div.spacer'),
      h('button.nav', { onclick: () => lockVault() }, icon('lock'), h('span', 'Lock')),
    );
  },

  renderTabs() {
    this.renderNav();
    const mobile = this.shell?.mobile;
    if (mobile) {
      const n = this.tabs.length;
      this.mobileBar.replaceChildren(...(n && !this.active ? [h('button.sess-pill', { onclick: () => this.selectTab(this.tabs.at(-1).id) }, icon('terminal', 16), `${n} open session${n > 1 ? 's' : ''}`)] : []));
      this.mobileBar.style.display = n && !this.active ? '' : 'none';
      return;
    }
    const tabEl = (t) => h('div.tab' + (t.id === this.active ? '.on' : '') + (t.session.state === 'connected' || t.kind === 'sftp' || t.kind === 'dash' || t.kind === 'agent' ? '' : '.dim'), { onclick: () => this.selectTab(t.id), onauxclick: (e) => { if (e.button === 1) this.closeTab(t.id); } },
      icon(t.kind === 'sftp' ? 'sftp' : t.kind === 'shared' ? 'eye' : t.kind === 'dash' ? 'gauge' : t.kind === 'agent' ? 'robot' : 'terminal', 14), h('span', t.title), t.session.share?.active ? icon('share', 12) : null,
      h('button.tab-x', { onclick: (e) => { e.stopPropagation(); this.closeTab(t.id); }, title: 'Close' }, icon('x', 12)));
    const terms = this.tabs.filter((t) => t.kind === 'term' || t.kind === 'shared').length;
    this.tabsEl.replaceChildren(
      h('div.tab.home' + (this.active == null ? '.on' : ''), { onclick: () => { this.active = null; this.render(); } }, icon('server', 14), h('span', 'Vault')),
      ...this.tabs.map(tabEl),
      h('div.spacer'),
      terms > 1 ? h('button.tool' + (this.split ? '.on' : ''), { onclick: () => { this.split = !this.split; if (this.split && !this.active) this.active = this.tabs.find((t) => t.kind === 'term' || t.kind === 'shared').id; this.render(); }, title: 'Split view: show all terminals' }, icon('split', 16), h('span', 'Split')) : null,
      terms > 1 ? h('button.tool' + (this.broadcast ? '.on.warn' : ''), { onclick: () => { this.broadcast = !this.broadcast; this.renderTabs(); toast(this.broadcast ? 'Broadcast ON: typing goes to every open terminal' : 'Broadcast off', this.broadcast ? 'warn' : 'info'); this.activeTab()?.session.focus(); }, title: 'Broadcast input to all terminals' }, icon('broadcast', 16), h('span', 'Broadcast')) : null,
    );
  },

  renderWorkspace() {
    const tab = this.activeTab();
    const mobile = this.shell.mobile;
    this.workEl.style.display = tab ? '' : 'none';
    this.viewEl.style.display = tab ? 'none' : '';
    if (!tab) { this.workEl.querySelectorAll('.term-wrap, .sftp-wrap').forEach((e) => e.remove()); return; }
    const isTerm = (t) => t.kind === 'term' || t.kind === 'shared';
    const showSplit = this.split && !mobile && isTerm(tab);
    const visible = showSplit ? this.tabs.filter(isTerm) : [tab];
    const head = h('div.ws-head',
      mobile ? iconBtn('back', 'Back to vault', () => { this.active = null; this.render(); }) : null,
      mobile ? h('select.input.tab-select', { onchange: (e) => this.selectTab(e.target.value) }, this.tabs.map((t) => h('option', { value: t.id, selected: t.id === tab.id }, `${t.kind === 'sftp' ? 'SFTP · ' : t.kind === 'dash' ? 'Dashboard · ' : ''}${t.title}`))) : h('div.ws-title', icon(tab.kind === 'sftp' ? 'sftp' : tab.kind === 'dash' ? 'gauge' : tab.kind === 'agent' ? 'robot' : 'terminal', 15), h('span', tab.title), tab.host ? h('span.muted', tab.host.address) : null),
      h('div.ws-tools', this.sessionTools(tab), mobile && this.tabs.filter((t) => t.kind === 'term').length > 1 ? iconBtn('broadcast', 'Broadcast input', () => { this.broadcast = !this.broadcast; toast(this.broadcast ? 'Broadcast ON' : 'Broadcast off'); this.renderWorkspace(); }, this.broadcast ? 'on' : '') : null,
        mobile ? iconBtn('x', 'Close session', () => this.closeTab(tab.id)) : null),
    );
    let grid = this.workEl.querySelector('.ws-grid');
    if (!grid) { grid = h('div.ws-grid'); this.workEl.replaceChildren(head, grid); }
    else this.workEl.replaceChild(head, this.workEl.firstChild);
    grid.className = 'ws-grid n' + Math.min(visible.length, 4) + (showSplit ? ' split' : '');
    // detach sessions not visible
    for (const t of this.tabs) if (!visible.includes(t) && t.session.el.parentNode === grid) t.session.el.remove();
    for (const t of visible) {
      t.session.mount(grid);
      t.session.el.classList.toggle('focused', t.id === tab.id);
      t.session.el.onclick = showSplit ? () => { if (this.active !== t.id) { this.active = t.id; this.renderWorkspace(); this.renderTabs(); } } : null;
      grid.appendChild(t.session.el); // keep order
    }
    requestAnimationFrame(() => { visible.forEach((t) => t.session.refit?.()); tab.session.focus(); });
  },

  renderView() {
    if (this.activeTab()) return;
    const v = NAV.find((n) => n[0] === this.view) || NAV[0];
    const scroll = this.viewEl.scrollTop;
    this.viewEl.replaceChildren(v[3](this));
    this.viewEl.scrollTop = scroll;
  },
};
window.zealApp = app;

// ---------- lock screen ----------
function lockScreen() {
  const root = document.getElementById('app');
  // Modals and menus live on <body>; remove them so a key/password editor isn't left on screen after auto-lock
  document.querySelectorAll('.overlay, .popmenu').forEach((e) => e.remove());
  app.shell = null;
  const first = !hasVault();
  const pw = h('input.input', { type: 'password', placeholder: 'Master password', autocomplete: 'current-password' });
  const pw2 = first ? h('input.input', { type: 'password', placeholder: 'Repeat password' }) : null;
  const err = h('div.err');
  const submit = async () => {
    err.textContent = '';
    if (first) {
      if (pw.value.length < 8) return (err.textContent = 'Use at least 8 characters');
      if (pw.value !== pw2.value) return (err.textContent = 'Passwords do not match');
      go.disabled = true; go.textContent = 'Creating vault…';
      await createVault(pw.value);
    } else {
      go.disabled = true; go.textContent = 'Unlocking…';
      try { await unlockVault(pw.value); } catch { go.disabled = false; go.textContent = 'Unlock'; pw.select(); return (err.textContent = 'Wrong password'); }
    }
    onUnlocked();
  };
  const go = h('button.btn.primary.big', { onclick: submit }, first ? 'Create vault' : 'Unlock');
  [pw, pw2].forEach((i) => i && i.addEventListener('keydown', (e) => e.key === 'Enter' && submit()));
  root.replaceChildren(h('div.lock', h('div.lock-card',
    h('div.logo.big', icon('terminal', 30)), h('h1', 'ZealTerm'),
    h('p.muted', first ? 'Create a master password. It encrypts every host, password and key on this device. It cannot be recovered.' : 'Your vault is locked.'),
    pw, pw2, err, go,
    first ? null : h('button.link', { onclick: async () => { if (confirm('Erase the local vault on this device? Synced data stays on your server.')) { localStorage.clear(); location.reload(); } } }, 'Forgot password? Erase this device'),
  )));
  setTimeout(() => { if (document.activeElement === document.body) pw.focus(); }, 50);
}

let lockTimer;
function armAutoLock() {
  clearTimeout(lockTimer);
  const m = Number(store.settings.autoLockMin);
  if (m > 0 && store.unlocked) lockTimer = setTimeout(() => lockVault(), m * 60000);
}
['pointerdown', 'keydown'].forEach((e) => document.addEventListener(e, () => store.unlocked && armAutoLock(), { passive: true }));

let startedOnce = false;
function onUnlocked() {
  app.shell = null;
  // keep open sessions across lock/unlock
  app.render();
  app.applySettings();
  armAutoLock();
  updateWidgetSources();
  if (store.account?.token) syncNow().then(() => app.render());
  if (!startedOnce) {
    startedOnce = true;
    for (const r of list('forwards').filter((x) => x.autoStart)) startRule(r).catch((e) => toast(`Forward “${r.label}”: ${e.message}`, 'error'));
  }
}

// Android home-screen widget: tell it which servers report status (from Phone alerts setup).
let widgetTimer;
function updateWidgetSources() {
  if (native.kind !== 'android' || !store.unlocked) return;
  clearTimeout(widgetTimer);
  widgetTimer = setTimeout(() => {
    const server = store.account?.server;
    const sources = server ? list('hosts').filter((x) => x.statusToken && x.alerts?.widget !== false).map((x) => ({ name: hostTitle(x), url: `${server}/api/status/${x.statusToken}` })) : [];
    native.call('setWidgetSources', { sources }).catch(() => {});
  }, 1000);
}

onChange((what) => {
  if (what === 'lock') { lockScreen(); return; }
  if (what === 'data') updateWidgetSources();
  if (!store.unlocked) return;
  if (what === 'sync') { app.renderNav(); if (!app.activeTab() && app.view === 'teams') app.renderView(); return; }
  if (!app.activeTab()) app.renderView();
  app.renderNav();
});
window.addEventListener('zt-forwards', () => { if (!app.activeTab() && app.view === 'forwards') app.renderView(); });
let lastMobile = isMobileDevice();
window.addEventListener('resize', () => { const m = isMobileDevice(); if (m !== lastMobile) { lastMobile = m; app.render(); } });
document.addEventListener('keydown', (e) => {
  if (!store.unlocked) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.shiftKey && e.code === 'KeyT') { e.preventDefault(); app.active = null; app.view = 'hosts'; app.render(); setTimeout(() => document.querySelector('.search')?.focus(), 50); }
  if (mod && e.shiftKey && e.code === 'KeyW' && app.active) { e.preventDefault(); app.closeTab(app.active); }
  if (e.ctrlKey && e.key === 'Tab' && app.tabs.length) { e.preventDefault(); const order = [null, ...app.tabs.map((t) => t.id)]; const cur = order.indexOf(app.active); app.active = order[(cur + (e.shiftKey ? -1 : 1) + order.length) % order.length]; app.render(); }
});

// Save pending vault edits and session logs before the app goes away
window.zealNative?.onAppClosing?.(() => Promise.all([flushPersist(), flushAllRecorders()]));
window.addEventListener('pagehide', () => { if (store.unlocked) { persistNow(); flushAllRecorders(); } });
document.addEventListener('visibilitychange', () => { if (document.hidden && store.unlocked) { persistNow(); flushAllRecorders(); } });

// boot
(async () => {
  document.documentElement.dataset.platform = native.kind;
  if (await tryDeviceUnlock()) onUnlocked(); else lockScreen();
})();
