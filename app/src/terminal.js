import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { native } from './transport.js';
import { store, persist, list, get, put, hostTitle, effectiveHost } from './vault.js';
import { THEMES } from './themes.js';
import { openHostConn, errText } from './connect.js';
import { Recorder } from './logs.js';
import { h, icon, btn, iconBtn, toast, modal, copyText, promptDlg } from './ui/dom.js';
import * as ai from './ai.js';
import { FixPanel, looksLikeError } from './fixer.js';
import { checkDanger } from './danger.js';
import { showDoctor } from './doctor.js';
import { editHost } from './ui/hosts.js';
import { get as vaultGet } from './vault.js';

const bySid = new Map();
// Output can reach us before the shell() call has returned its sid (Android batches events on another
// thread). Hold it briefly instead of dropping the login banner and first prompt.
const early = new Map(); // sid -> { chunks, closed, t }
function stash(sid) { let e = early.get(sid); if (!e) { e = { chunks: [], closed: false, t: Date.now() }; early.set(sid, e); } return e; }
setInterval(() => { const now = Date.now(); for (const [sid, e] of early) if (now - e.t > 10000) early.delete(sid); }, 5000);
function bindSid(sid, session) {
  bySid.set(sid, session);
  const e = early.get(sid); if (!e) return;
  early.delete(sid);
  for (const d of e.chunks) session.receive(d);
  if (e.closed) session.onRemoteClose();
}
native.on((ev) => {
  if (ev.type === 'data') { const s = bySid.get(ev.sid); if (s) s.receive(ev.data); else { const e = stash(ev.sid); if (e.chunks.length < 500) e.chunks.push(ev.data); } }
  else if (ev.type === 'close') { const s = bySid.get(ev.sid); if (s) s.onRemoteClose(); else stash(ev.sid).closed = true; }
});

export function termOptions() {
  const s = store.settings;
  return {
    theme: THEMES[s.theme] || THEMES['zeal-dark'], fontSize: Number(s.fontSize) || 14, fontFamily: s.fontFamily,
    cursorStyle: s.cursorStyle, cursorBlink: !!s.cursorBlink, scrollback: Number(s.scrollback) || 10000,
    allowProposedApi: true, macOptionIsMeta: true, rightClickSelectsWord: false, convertEol: false,
  };
}

// ---- per-server command frequency (for "save this command?" and favourites) ----
const hostKey = (host) => host?.id || host?.address || '';
function freqTable(host) {
  store.settings._freq = store.settings._freq || {};
  const k = hostKey(host); if (!k) return null;
  return (store.settings._freq[k] = store.settings._freq[k] || {});
}
export function frequentFor(host, n = 6) {
  const t = store.settings._freq?.[hostKey(host)] || {};
  // risky commands are never offered as one-tap favourites
  return Object.entries(t).filter(([cmd]) => !checkDanger(cmd)).sort((a, b) => b[1].n - a[1].n || b[1].t - a[1].t).slice(0, n).map(([cmd, v]) => ({ cmd, n: v.n }));
}

function history() { store.settings._history = store.settings._history || []; return store.settings._history; }
function remember(cmd) {
  cmd = cmd.trim(); if (!cmd || cmd.length < 2 || cmd.length > 500) return;
  const hst = history(); const i = hst.indexOf(cmd); if (i >= 0) hst.splice(i, 1);
  hst.push(cmd); if (hst.length > 1000) hst.shift(); persist();
}

const KEYS = [
  ['ESC', '\x1b'], ['TAB', '\t'], ['CTRL', 'ctrl'], ['ALT', 'alt'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'],
  ['|', '|'], ['/', '/'], ['-', '-'], ['~', '~'], ['HOME', '\x1b[H'], ['END', '\x1b[F'], ['PGUP', '\x1b[5~'], ['PGDN', '\x1b[6~'], ['^C', '\x03'], ['^D', '\x04'], ['^Z', '\x1a'], ['^L', '\x0c'],
];

export class TermSession {
  /** host: vault host object. opts.backend overrides the SSH backend (used by session sharing guests). */
  constructor(host, opts = {}) {
    this.host = host; this.opts = opts; this.id = 't' + Math.random().toString(36).slice(2, 9);
    this.title = opts.title || hostTitle(host || {});
    this.state = 'idle'; this.line = ''; this.listeners = { status: new Set(), output: new Set() };
    this.ring = ''; // last output for share snapshots / AI context
    this.mods = { ctrl: false, alt: false };
    this.build();
  }

  on(evt, fn) { this.listeners[evt].add(fn); return () => this.listeners[evt].delete(fn); }
  setState(s, msg) { this.state = s; this.statusMsg = msg; this.renderOverlay(); this.listeners.status.forEach((f) => f(s)); }

  build() {
    this.termEl = h('div.term-surface');
    this.overlay = h('div.term-overlay');
    this.suggest = h('div.suggest-bar');
    this.searchBox = this.buildSearch();
    this.keybar = h('div.keybar', KEYS.map(([label, seq]) => h('button.key', {
      'data-k': seq, type: 'button',
      onpointerdown: (e) => { e.preventDefault(); this.pressKey(seq, e.currentTarget); },
    }, label)), native.voice ? h('button.key.accent', { type: 'button', title: 'Speak a command', onpointerdown: (e) => { e.preventDefault(); this.voiceCommand(); } }, icon('mic', 14)) : null,
    h('button.key.accent', { type: 'button', onpointerdown: (e) => { e.preventDefault(); this.aiCommand(); } }, icon('sparkle', 14)));
    this.fix = new FixPanel(this);
    this.fixBar = h('div.fix-bar', h('button.fix-chip', { type: 'button', onclick: () => { this.fixBar.classList.remove('show'); this.fix.open(this.lastFailed); } }, icon('sparkle', 14), h('span', 'Command failed. Fix this error')),
      h('button.fix-x', { type: 'button', title: 'Dismiss', onclick: () => this.fixBar.classList.remove('show') }, icon('x', 12)));
    this.outTotal = 0;
    this.saveBar = h('div.save-bar');
    this.el = h('div.term-wrap', this.termEl, this.searchBox, this.overlay, this.fix.el, this.fixBar, this.saveBar, this.suggest, this.keybar);

    this.term = new Terminal(termOptions());
    this.fit = new FitAddon(); this.search = new SearchAddon();
    this.term.loadAddon(this.fit); this.term.loadAddon(this.search);
    this.term.loadAddon(new WebLinksAddon((e, uri) => native.call('openExternal', { url: uri }).catch(() => window.open(uri))));
    this.term.onData((d) => this.userInput(d));
    this.term.onResize(({ cols, rows }) => this.sid && native.call('resize', this.sid, cols, rows).catch(() => {}));
    this.term.onSelectionChange(() => { if (store.settings.copyOnSelect && this.term.hasSelection()) navigator.clipboard?.writeText(this.term.getSelection()).catch(() => {}); });
    this.term.onBell(() => { if (store.settings.bell) { this.el.classList.add('bell'); setTimeout(() => this.el.classList.remove('bell'), 200); } });
    this.term.attachCustomKeyEventHandler((e) => this.keyHandler(e));
    this.el.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      if (this.term.hasSelection()) { copyText(this.term.getSelection()); this.term.clearSelection(); }
      else { const t = await navigator.clipboard?.readText().catch(() => ''); if (t) this.paste(t); }
    });
    this.ro = new ResizeObserver(() => this.refit());
  }

  mount(parent) {
    if (this.el.parentNode !== parent) parent.appendChild(this.el);
    if (!this.opened) { this.term.open(this.termEl); this.opened = true; this.ro.observe(this.termEl); }
    requestAnimationFrame(() => this.refit());
  }
  refit() { if (this.fixedSize || !this.el.isConnected || !this.el.offsetWidth) return; try { this.fit.fit(); } catch {} }
  focus() { this.term.focus(); }
  applySettings() { const o = termOptions(); for (const k of ['theme', 'fontSize', 'fontFamily', 'cursorStyle', 'cursorBlink', 'scrollback']) this.term.options[k] = o[k]; this.refit(); }

  keyHandler(e) {
    if (e.type !== 'keydown') return true;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && e.code === 'KeyC') { if (this.term.hasSelection()) copyText(this.term.getSelection()); return false; }
    if (mod && e.shiftKey && e.code === 'KeyV') { navigator.clipboard?.readText().then((t) => t && this.paste(t)); return false; }
    if (mod && e.shiftKey && e.code === 'KeyF') { this.toggleSearch(true); return false; }
    if (mod && e.shiftKey && e.code === 'KeyI') { this.aiCommand(); return false; }
    if (e.ctrlKey && e.code === 'Space') { const first = this.suggest.querySelector('.chip'); if (first) first.click(); return false; }
    if (mod && (e.key === '=' || e.key === '+')) { this.zoom(1); return false; }
    if (mod && e.key === '-') { this.zoom(-1); return false; }
    return true;
  }
  zoom(d) { this.term.options.fontSize = Math.max(8, Math.min(32, this.term.options.fontSize + d)); this.refit(); }

  pressKey(seq, btnEl) {
    if (seq === 'ctrl' || seq === 'alt') { this.mods[seq] = !this.mods[seq]; btnEl.classList.toggle('on', this.mods[seq]); return; }
    this.userInput(seq); this.focusSoft();
  }
  focusSoft() { /* keep soft keyboard state as is */ }

  applyMods(d) {
    if (!this.mods.ctrl && !this.mods.alt) return d;
    if (d.length === 1) {
      if (this.mods.ctrl) { const c = d.toUpperCase().charCodeAt(0); if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64); else if (d === ' ') d = '\x00'; }
      if (this.mods.alt) d = '\x1b' + d;
    }
    this.mods.ctrl = this.mods.alt = false;
    this.keybar.querySelectorAll('.key.on').forEach((b) => b.classList.remove('on'));
    return d;
  }

  paste(text) { this.term.paste(text); }

  userInput(d) {
    if (this.state !== 'connected') {
      if (this.state === 'closed' && (d === '\r' || d === ' ')) this.start();
      return;
    }
    d = this.applyMods(d);
    if (d === '\r' && this.line && !this.bypassDanger && store.settings.dangerGuard !== false && !this.secret) {
      const risk = checkDanger(this.line);
      if (risk) { this.confirmDanger(risk, this.line); return; } // Enter is held back until the user decides
    }
    this.track(d);
    this.send(d);
    if (this.onInput) this.onInput(d, this);
  }
  send(d) { if (this.backend) this.backend.write(d); else if (this.sid) native.call('write', this.sid, d).catch(() => {}); }

  receive(d) {
    this.term.write(d);
    this.outTotal += d.length;
    if (this.pendingCmd) { clearTimeout(this.errTimer); this.errTimer = setTimeout(() => this.checkError(), 700); }
    this.ring = (this.ring + d).slice(-64000);
    this.rec?.push(d);
    this.listeners.output.forEach((f) => f(d));
  }

  // ---------- autocomplete ----------
  /** True when the text just before the cursor looks like a password/passphrase/OTP prompt (echo is usually off). */
  atSecretPrompt() {
    const tail = this.ring.slice(-200).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
    const lastLine = tail.split(/\r?\n/).pop() || '';
    return /(pass(word|phrase|code)?|pin|otp|token|secret|verification code)[^\n]*[:?]\s*$/i.test(lastLine);
  }

  track(d) {
    // once the user starts typing the next command, stop watching the previous command's output
    if (this.pendingCmd && d !== '\r' && !d.startsWith('\x1b')) { clearTimeout(this.errTimer); this.pendingCmd = null; }
    if (this.line === '' && d !== '\r') this.secret = this.atSecretPrompt();
    if (d === '\r') {
      if (this.line !== '') this.beginCommand(this.line == null ? '(command)' : this.line);
      if (this.line && !this.secret && !this.atSecretPrompt()) { remember(this.line); this.countCommand(this.line); }
      this.line = ''; this.secret = false;
    }
    else if (d === '\x7f' || d === '\b') { if (this.line != null) this.line = this.line.slice(0, -1); }
    else if (d === '\x03' || d === '\x15') this.line = '';
    else if (d.startsWith('\x1b') || d === '\t' || d.length > 1 && /[\x00-\x1f]/.test(d)) this.line = null;
    else if (this.line != null && !/[\x00-\x1f]/.test(d)) this.line += d;
    else if (this.line == null && d === '\r') this.line = '';
    this.updateSuggest();
  }

  updateSuggest() {
    clearTimeout(this.aiTimer);
    const line = this.line;
    if (!store.settings.autocomplete || !line || line.length < 2 || this.secret) { this.suggest.replaceChildren(); this.suggest.classList.remove('show'); return; }
    const seen = new Set(); const cands = [];
    const hst = history();
    for (let i = hst.length - 1; i >= 0 && cands.length < 4; i--) { const c = hst[i]; if (c.startsWith(line) && c !== line && !seen.has(c)) { seen.add(c); cands.push({ text: c, kind: 'history' }); } }
    for (const s of list('snippets')) { const sc = (s.script || '').trim(); if (!sc.includes('\n') && sc.startsWith(line) && sc !== line && !seen.has(sc) && cands.length < 6) { seen.add(sc); cands.push({ text: sc, kind: 'snippet', label: s.name }); } }
    this.renderSuggest(cands);
    if (!cands.length && store.settings.aiAutocomplete && ai.aiReady() && line.length >= 3) {
      this.aiTimer = setTimeout(async () => {
        const at = line;
        try { const s = await ai.suggestCompletion(at, hst); if (this.line === at && s && s.startsWith(at) && s !== at) this.renderSuggest([{ text: s, kind: 'ai' }]); } catch {}
      }, 700);
    }
  }
  renderSuggest(cands) {
    this.suggest.replaceChildren(...cands.map((c, i) => h('button.chip' + (c.kind === 'ai' ? '.ai' : ''), {
      type: 'button', title: i === 0 ? 'Ctrl+Space to accept' : '',
      onpointerdown: (e) => { e.preventDefault(); this.acceptSuggestion(c.text); },
      onclick: () => this.acceptSuggestion(c.text),
    }, c.kind === 'ai' ? icon('sparkle', 12) : c.kind === 'snippet' ? icon('code', 12) : null, h('span', c.text))));
    this.suggest.classList.toggle('show', cands.length > 0);
  }
  acceptSuggestion(text) {
    if (this.line == null || !text.startsWith(this.line)) return;
    const suffix = text.slice(this.line.length);
    this.userInput(suffix);
    this.term.focus();
  }

  // ---------- risky commands ----------
  async confirmDanger(risk, command) {
    const why = h('p', risk.why);
    const explainBtn = ai.aiReady() ? btn('Explain this command', async () => { why.textContent = 'Thinking…'; try { why.textContent = await ai.explain(`Explain what this command will do and what could go wrong: ${command}`); } catch (e) { why.textContent = e.message; } }, 'small', 'sparkle') : null;
    const ok = await modal(risk.level === 'high' ? 'Dangerous command' : 'Are you sure?', h('div.danger-box.' + risk.level,
      h('div.danger-title', icon('bolt', 18), h('b', risk.title)), h('code.danger-cmd', command), why, explainBtn,
      h('small.muted', 'You can turn these warnings off in Settings → Terminal.')),
    [{ label: 'Cancel', value: false, cls: 'primary' }, { label: 'Run anyway', value: true, cls: 'danger' }]);
    if (ok) { this.bypassDanger = true; try { this.userInput('\r'); } finally { this.bypassDanger = false; } }
    this.term.focus();
  }

  // ---------- smart saved commands ----------
  countCommand(cmd) {
    cmd = cmd.trim(); if (cmd.length < 6 || cmd.length > 300) return;
    const t = freqTable(this.host); if (!t) return;
    const e = (t[cmd] = t[cmd] || { n: 0, t: 0 }); e.n++; e.t = Date.now();
    const keys = Object.keys(t); if (keys.length > 300) { keys.sort((a, b) => t[a].t - t[b].t).slice(0, keys.length - 300).forEach((k) => delete t[k]); }
    persist();
    store.settings._freqDismissed = store.settings._freqDismissed || [];
    const saved = list('snippets').some((s) => (s.script || '').trim() === cmd);
    if (e.n === 3 && cmd.length >= 10 && !saved && !checkDanger(cmd) && !store.settings._freqDismissed.includes(cmd)) this.offerSave(cmd);
  }
  offerSave(cmd) {
    const close = () => this.saveBar.classList.remove('show');
    this.saveBar.replaceChildren(icon('star', 14), h('span', 'You run this often: '), h('code', cmd.length > 60 ? cmd.slice(0, 57) + '…' : cmd),
      h('div.spacer'),
      btn('Save it', async () => {
        close();
        const name = await promptDlg('Save command', 'Name', cmd.split(/\s+/).slice(0, 3).join(' '));
        if (name) { put('snippets', { name, script: cmd, tags: [hostTitle(this.host)] }); toast('Saved. Find it under Saved commands or the </> button.'); }
        this.term.focus();
      }, 'primary small'),
      h('button.fix-x', { type: 'button', title: "Don't ask again", onclick: () => { store.settings._freqDismissed.push(cmd); persist(); close(); } }, icon('x', 12)));
    this.saveBar.classList.add('show');
    setTimeout(close, 20000);
  }

  // ---------- error detection ----------
  beginCommand(command) {
    this.pendingCmd = { command, start: this.outTotal };
    this.fixBar.classList.remove('show');
    clearTimeout(this.errTimer);
  }
  checkError() {
    const p = this.pendingCmd; if (!p) return;
    const n = this.outTotal - p.start;
    if (n <= 0) return;
    const out = this.ring.slice(-Math.min(n, this.ring.length));
    if (looksLikeError(out)) { this.lastFailed = { command: p.command, output: out }; this.fixBar.classList.add('show'); }
  }
  /** Type a command and press Enter, as if the user did (goes through the same checks). */
  runCommand(cmd) {
    if (this.state !== 'connected') return toast('Not connected', 'error');
    this.fix.hide();
    this.userInput('\x15'); // clear anything half-typed
    this.userInput(cmd);
    this.userInput('\r');
    this.focus();
  }
  openFix() {
    if (this.lastFailed) return this.fix.open(this.lastFailed);
    const out = this.ring.slice(-4000);
    this.fix.open({ command: this.pendingCmd?.command || '(last command)', output: out }, { forceAi: false });
  }

  // ---------- search ----------
  buildSearch() {
    const inp = h('input.input', { placeholder: 'Search', onkeydown: (e) => { if (e.key === 'Enter') this.search[e.shiftKey ? 'findPrevious' : 'findNext'](inp.value); if (e.key === 'Escape') this.toggleSearch(false); } });
    this.searchInput = inp;
    return h('div.term-search', inp, iconBtn('up', 'Previous', () => this.search.findPrevious(inp.value)), iconBtn('chevron', 'Next', () => this.search.findNext(inp.value)), iconBtn('x', 'Close', () => this.toggleSearch(false)));
  }
  toggleSearch(on) { this.searchBox.classList.toggle('show', on); if (on) this.searchInput.focus(); else { this.search.clearDecorations?.(); this.term.focus(); } }

  // ---------- AI ----------
  async aiCommand() {
    if (!ai.aiReady()) return toast('Add your AI API key in Settings → AI assistant', 'error');
    const inp = h('input.input', { placeholder: 'e.g. find files over 100MB in /var' });
    const out = h('pre.ai-out.hidden');
    let cmd = '';
    const gen = async () => {
      if (!inp.value.trim()) return false;
      out.classList.remove('hidden'); out.textContent = 'Thinking…';
      try { cmd = await ai.generateCommand(inp.value, { cwdHint: this.ring.slice(-800) }); out.textContent = cmd; } catch (e) { out.textContent = e.message; cmd = ''; }
      return false;
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); gen(); } });
    const r = await modal('Ask AI for a command', h('div', inp, out, h('small.muted', 'The command is inserted, not run, so you can review it.')), [
      { label: 'Generate', onClick: gen },
      { label: 'Insert', cls: 'primary', onClick: async () => { if (!cmd) await gen(); return cmd || false; } },
    ]);
    if (r) { this.userInput(r); this.term.focus(); }
  }

  /** Speak in English/Hindi/Hinglish -> a command is typed (not run) so you can check it first. */
  async voiceCommand() {
    if (!native.voice) return toast('Voice input works in the Android app', 'error');
    let said;
    try { said = (await native.voice({ prompt: 'Say what you want to do' })).trim(); } catch (e) { if (e.code !== 'CANCELLED') toast(e.message, 'error'); return; }
    if (!said) return;
    let cmd = said;
    if (ai.aiReady()) {
      toast(`Heard: "${said}"`);
      try { cmd = await ai.commandFromSpeech(said, { cwdHint: this.ring.slice(-600) }); } catch (e) { toast(e.message, 'error'); return; }
    }
    this.userInput('\x15'); this.userInput(cmd); this.focus();
    toast('Check the command, then press Enter to run it');
  }

  async aiExplain() {
    if (!ai.aiReady()) return toast('Add your AI API key in Settings → AI assistant', 'error');
    const text = this.term.hasSelection() ? this.term.getSelection() : this.ring.slice(-3000).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
    const out = h('pre.ai-out', 'Thinking…');
    modal('AI explanation', out, [], { wide: true });
    try { out.textContent = await ai.explain(text); } catch (e) { out.textContent = e.message; }
  }

  // ---------- connection lifecycle ----------
  renderOverlay() {
    const o = this.overlay;
    o.className = 'term-overlay ' + (this.state === 'connected' ? '' : 'show');
    if (this.state === 'connecting') o.replaceChildren(h('div.spinner'), h('div', this.statusMsg || 'Connecting…'));
    else if (this.state === 'error' || this.state === 'closed') {
      o.replaceChildren(
        h('div.ov-title', this.state === 'error' ? 'Connection failed' : 'Session closed'),
        this.statusMsg ? h('div.muted', this.statusMsg) : null,
        h('div.row', this.opts.backend ? null : btn('Reconnect', () => this.start(), 'primary', 'refresh'),
          this.lastError && !this.opts.backend ? btn('Diagnose', () => this.diagnose(), '', 'search') : null,
          btn('Close tab', () => this.onCloseRequest && this.onCloseRequest())),
      );
    } else o.replaceChildren();
  }

  diagnose() {
    showDoctor(this.host, this.lastError, {
      onRetry: () => this.start(),
      onEdit: async () => {
        const saved = this.host.id && vaultGet('hosts', this.host.id) ? await editHost(vaultGet('hosts', this.host.id)) : await editHost({ ...this.host, id: undefined });
        if (saved) { this.host = saved; this.title = hostTitle(saved); this.start(); }
      },
    });
  }

  async start() {
    if (this.disposed || this.starting) return; // e.g. Enter + Reconnect pressed together
    if (this.opts.backend) { this.backend = this.opts.backend; this.backend.attach(this); this.setState('connected'); return; }
    this.starting = true;
    this.setState('connecting', 'Connecting…');
    let connId = null;
    try {
      const r = await openHostConn(this.host, { onStatus: (m) => !this.disposed && this.setState('connecting', m) });
      connId = r.connId;
      // the tab may have been closed while we were connecting: don't leave an invisible session running
      if (this.disposed) { native.call('closeConn', connId).catch(() => {}); return; }
      this.connId = connId; this.cfg = r.cfg;
      this.refit();
      const { sid } = await native.call('shell', connId, { cols: this.term.cols, rows: this.term.rows, env: r.cfg.env });
      if (this.disposed) { native.call('closeConn', connId).catch(() => {}); return; }
      this.sid = sid;
      this.lastError = null;
      this.setState('connected');
      if (store.settings.recordSessions) this.rec = new Recorder({ host: hostTitle(this.host), hostId: this.host.id });
      bindSid(sid, this);
      if (this.state !== 'connected') return; // closed while starting (early close event)
      this.term.focus();
      const eff = effectiveHost(this.host);
      const snip = get('snippets', eff.startupSnippetId);
      if (snip) setTimeout(() => this.send(snip.script.replace(/\n/g, '\r') + '\r'), 600);
    } catch (e) {
      if (connId && !this.sid) { native.call('closeConn', connId).catch(() => {}); this.connId = null; }
      this.lastError = e;
      if (!this.disposed) this.setState(e.code === 'CANCELLED' ? 'closed' : 'error', errText(e));
    } finally { this.starting = false; }
  }

  onRemoteClose() {
    if (this.sid) bySid.delete(this.sid);
    this.sid = null;
    this.rec?.flush(true); this.rec = null;
    if (this.connId) native.call('closeConn', this.connId).catch(() => {});
    this.connId = null;
    this.term.write('\r\n\x1b[90m[session closed — press Enter to reconnect]\x1b[0m\r\n');
    this.setState('closed', '');
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.ro.disconnect();
    this.rec?.flush(true);
    if (this.share) this.share.stop();
    if (this.sid) { bySid.delete(this.sid); await native.call('closeShell', this.sid).catch(() => {}); }
    if (this.connId) await native.call('closeConn', this.connId).catch(() => {});
    if (this.backend) this.backend.close?.();
    this.term.dispose(); this.el.remove();
  }
}
