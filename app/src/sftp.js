import { native, isMobileDevice } from './transport.js';
import { hostTitle } from './vault.js';
import { openHostConn, errText, toastErr } from './connect.js';
import { h, icon, iconBtn, btn, toast, modal, promptDlg, confirmDlg, fmtBytes, fmtDate } from './ui/dom.js';
import { b64, unb64 } from './crypto.js';

const transfers = new Map();
native.on((ev) => { if (ev.type === 'transfer') { const t = transfers.get(ev.transferId); t && t.update(ev); } });

const posix = {
  join: (a, b) => (a.endsWith('/') ? a : a + '/') + b,
  parent: (p) => { if (p === '/' || !p) return '/'; const x = p.replace(/\/+$/, '').split('/'); x.pop(); return x.join('/') || '/'; },
};
const modeStr = (m, dir) => (dir ? 'd' : '-') + [6, 3, 0].map((s) => ((m >> s) & 4 ? 'r' : '-') + ((m >> s) & 2 ? 'w' : '-') + ((m >> s) & 1 ? 'x' : '-')).join('');

class Pane {
  constructor(sftp, kind) { this.sftp = sftp; this.kind = kind; this.path = ''; this.items = []; this.sel = new Set(); this.filter = ''; this.build(); }
  get remote() { return this.kind === 'remote'; }

  build() {
    this.pathInput = h('input.input.path', { onkeydown: (e) => { if (e.key === 'Enter') this.go(this.pathInput.value); } });
    this.listEl = h('div.file-list', { tabindex: 0 });
    this.listEl.addEventListener('dragover', (e) => { e.preventDefault(); this.listEl.classList.add('drop'); });
    this.listEl.addEventListener('dragleave', () => this.listEl.classList.remove('drop'));
    this.listEl.addEventListener('drop', (e) => this.onDrop(e));
    const filter = h('input.input.filter', { placeholder: 'Filter', oninput: (e) => { this.filter = e.target.value.toLowerCase(); this.render(); } });
    this.fileInput = h('input', { type: 'file', multiple: true, style: { display: 'none' }, onchange: (e) => this.uploadBrowserFiles([...e.target.files]) });
    const tools = [
      iconBtn('up', 'Parent folder', () => this.go(this.remote ? posix.parent(this.path) : null, true)),
      iconBtn('refresh', 'Refresh', () => this.go(this.path)),
      iconBtn('plus', 'New folder', () => this.mkdir()),
      iconBtn('edit', 'Rename', () => this.rename()),
      iconBtn('trash', 'Delete', () => this.del()),
    ];
    if (this.remote) {
      tools.push(iconBtn('lock', 'Permissions', () => this.chmod()));
      tools.push(iconBtn('file', 'Edit file', () => this.editFile()));
      tools.push(iconBtn('upload', 'Upload', () => this.sftp.hasLocal ? this.sftp.transfer(this.sftp.local, this) : this.pickUpload()));
      tools.push(iconBtn('download', 'Download', () => this.sftp.hasLocal ? this.sftp.transfer(this, this.sftp.local) : this.downloadSelected()));
    }
    this.el = h('div.pane', h('div.pane-head', h('span.pane-title', this.remote ? hostTitle(this.sftp.host) : 'This computer'), filter),
      h('div.pane-tools', tools, this.pathInput), this.listEl, this.fileInput);
  }

  async go(p, parent = false) {
    try {
      if (!this.remote && parent) p = await native.call('localParent', this.path);
      if (!p) p = this.remote ? await native.call('sftpRealpath', this.sftp.connId, '.') : await native.call('localHome');
      const items = this.remote ? await native.call('sftpList', this.sftp.connId, p) : await native.call('localList', p);
      this.path = p; this.items = items; this.sel.clear(); this.pathInput.value = p; this.render();
    } catch (e) { toastErr(e); }
  }

  full(name) { return this.remote ? posix.join(this.path, name) : native.call('localJoin', this.path, name); }

  render() {
    const rows = this.items.filter((f) => !this.filter || f.name.toLowerCase().includes(this.filter)).map((f) => {
      const row = h('div.file-row' + (this.sel.has(f.name) ? '.sel' : ''), {
        draggable: true,
        onclick: (e) => { if (!(e.ctrlKey || e.metaKey)) this.sel.clear(); this.sel.has(f.name) && (e.ctrlKey || e.metaKey) ? this.sel.delete(f.name) : this.sel.add(f.name); this.render(); },
        ondblclick: async () => { if (f.isDir || f.isLink) this.go(await this.full(f.name)); else if (this.remote) this.editFile(f.name); },
        ondragstart: (e) => { if (!this.sel.has(f.name)) { this.sel.clear(); this.sel.add(f.name); } e.dataTransfer.setData('text/zeal-pane', this.kind); this.sftp.dragFrom = this; },
      },
      icon(f.isDir ? 'folder' : 'file', 16), h('span.fname', f.name + (f.isLink ? ' →' : '')),
      h('span.fsize', f.isDir ? '' : fmtBytes(f.size)), h('span.fdate', fmtDate(f.mtime)), h('span.fmode', modeStr(f.mode, f.isDir)));
      if (isMobileDevice()) row.addEventListener('click', async () => { if (f.isDir || f.isLink) this.go(await this.full(f.name)); });
      return row;
    });
    this.listEl.replaceChildren(...(rows.length ? rows : [h('div.empty.small', 'Empty folder')]));
  }

  selected() { return this.items.filter((f) => this.sel.has(f.name)); }

  async mkdir() {
    const n = await promptDlg('New folder', 'Name'); if (!n) return;
    try { if (this.remote) await native.call('sftpMkdir', this.sftp.connId, posix.join(this.path, n)); else await native.call('localMkdir', await this.full(n)); this.go(this.path); } catch (e) { toastErr(e); }
  }
  async rename() {
    const [f] = this.selected(); if (!f) return toast('Select a file');
    const n = await promptDlg('Rename', 'New name', f.name); if (!n || n === f.name) return;
    try { if (this.remote) await native.call('sftpRename', this.sftp.connId, posix.join(this.path, f.name), posix.join(this.path, n)); else await native.call('localRename', await this.full(f.name), await this.full(n)); this.go(this.path); } catch (e) { toastErr(e); }
  }
  async del() {
    const sel = this.selected(); if (!sel.length) return toast('Select files');
    if (!(await confirmDlg('Delete', `Delete ${sel.length} item(s)? Folders are deleted recursively.`, 'Delete', true))) return;
    try { for (const f of sel) { if (this.remote) await native.call('sftpRemoveRecursive', this.sftp.connId, posix.join(this.path, f.name)); else await native.call('localRemove', await this.full(f.name)); } this.go(this.path); } catch (e) { toastErr(e); }
  }
  async chmod() {
    const [f] = this.selected(); if (!f) return toast('Select a file');
    const v = await promptDlg('Permissions', `Octal mode for ${f.name}`, (f.mode & 0o777).toString(8)); if (!v) return;
    try { await native.call('sftpChmod', this.sftp.connId, posix.join(this.path, f.name), parseInt(v, 8)); this.go(this.path); } catch (e) { toastErr(e); }
  }
  async editFile(name) {
    name = name || this.selected()[0]?.name; if (!name) return toast('Select a file');
    const p = posix.join(this.path, name);
    let text;
    try { text = new TextDecoder().decode(unb64(await native.call('sftpReadFile', this.sftp.connId, p, { maxBytes: 2 * 1024 * 1024 }))); } catch (e) { return toastErr(e); }
    const ta = h('textarea.input.mono.editor', { spellcheck: false }, text);
    const ok = await modal(`Edit ${name}`, ta, [{ label: 'Cancel', value: false }, { label: 'Save', value: true, cls: 'primary' }], { wide: true });
    if (!ok) return;
    try { await native.call('sftpWriteFile', this.sftp.connId, p, b64(new TextEncoder().encode(ta.value))); toast('Saved'); this.go(this.path); } catch (e) { toastErr(e); }
  }

  pickUpload() { this.fileInput.click(); }
  async uploadBrowserFiles(files) {
    for (const file of files) {
      const t = new TransferRow(`↑ ${file.name}`, this.sftp); t.update({ done: 0, total: file.size });
      try {
        const CH = 512 * 1024;
        for (let off = 0; off < file.size || off === 0; off += CH) {
          const buf = new Uint8Array(await file.slice(off, off + CH).arrayBuffer());
          await native.call('sftpWriteFile', this.sftp.connId, posix.join(this.path, file.name), b64(buf), { append: off > 0 });
          t.update({ done: Math.min(file.size, off + CH), total: file.size });
          if (file.size === 0) break;
        }
        t.update({ finished: true, done: file.size, total: file.size });
      } catch (e) { t.fail(errText(e)); }
    }
    this.fileInput.value = '';
    this.go(this.path);
  }
  async downloadSelected() {
    for (const f of this.selected().filter((x) => !x.isDir)) {
      const p = posix.join(this.path, f.name);
      try {
        if (native.kind === 'android') { const where = await native.call('sftpDownloadToDevice', this.sftp.connId, p, f.name); toast(`Saved to ${where}`); continue; }
        const data = unb64(await native.call('sftpReadFile', this.sftp.connId, p, { maxBytes: 200 * 1024 * 1024 }));
        const a = h('a', { href: URL.createObjectURL(new Blob([data])), download: f.name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      } catch (e) { toastErr(e); }
    }
  }

  async onDrop(e) {
    e.preventDefault(); this.listEl.classList.remove('drop');
    const from = e.dataTransfer.getData('text/zeal-pane');
    if (from && this.sftp.dragFrom && this.sftp.dragFrom !== this) return this.sftp.transfer(this.sftp.dragFrom, this);
    const files = [...(e.dataTransfer.files || [])];
    if (!files.length || !this.remote) return;
    const paths = files.map((f) => window.zealNative?.pathForFile?.(f)).filter(Boolean);
    if (paths.length && native.kind === 'electron') {
      for (const lp of paths) { const name = lp.split(/[\\/]/).pop(); await this.sftp.runTransfer('up', lp, posix.join(this.path, name), name); }
      this.go(this.path);
    } else this.uploadBrowserFiles(files);
  }
}

class TransferRow {
  constructor(label, sftp) {
    this.bar = h('div.tbar-fill'); this.txt = h('span.muted', '');
    this.el = h('div.transfer', h('span.tname', label), h('div.tbar', this.bar), this.txt);
    sftp.transfersEl.prepend(this.el); sftp.transfersEl.classList.add('show');
  }
  update({ done, total, finished }) {
    const pct = total ? Math.round((done / total) * 100) : 100;
    this.bar.style.width = pct + '%'; this.txt.textContent = finished ? 'Done' : `${fmtBytes(done)} / ${fmtBytes(total)}`;
    if (finished) { this.el.classList.add('ok'); setTimeout(() => this.el.remove(), 6000); }
  }
  fail(msg) { this.el.classList.add('err'); this.txt.textContent = msg; }
}

export class SftpSession {
  constructor(host) {
    this.host = host; this.id = 'f' + Math.random().toString(36).slice(2, 9); this.title = hostTitle(host);
    this.hasLocal = native.kind === 'electron' || (native.kind === 'web' && !isMobileDevice());
    this.transfersEl = h('div.transfers');
    this.status = h('div.term-overlay.show', h('div.spinner'), h('div', 'Connecting…'));
    this.remote = new Pane(this, 'remote');
    if (this.hasLocal) this.local = new Pane(this, 'local');
    this.el = h('div.sftp-wrap', h('div.panes' + (this.hasLocal ? '.dual' : ''), this.local?.el, this.remote.el), this.transfersEl, this.status);
  }
  mount(parent) { if (this.el.parentNode !== parent) parent.appendChild(this.el); }
  focus() {}
  async start() {
    try {
      const { connId } = await openHostConn(this.host, { onStatus: (m) => { this.status.lastChild.textContent = m; } });
      if (this.disposed) { native.call('closeConn', connId).catch(() => {}); return; } // tab closed while connecting
      this.connId = connId; this.status.classList.remove('show');
      await Promise.all([this.remote.go(), this.local?.go()]);
    } catch (e) {
      this.status.replaceChildren(h('div.ov-title', 'SFTP connection failed'), h('div.muted', errText(e)), btn('Retry', () => { this.status.replaceChildren(h('div.spinner'), h('div', 'Connecting…')); this.start(); }, 'primary'));
    }
  }
  async runTransfer(dir, src, dst, label) {
    const id = 'x' + Math.random().toString(36).slice(2);
    const row = new TransferRow(`${dir === 'up' ? '↑' : '↓'} ${label}`, this);
    transfers.set(id, row);
    try { await native.call(dir === 'up' ? 'sftpUpload' : 'sftpDownload', this.connId, src, dst, id); row.update({ finished: true, done: 1, total: 1 }); }
    catch (e) { row.fail(errText(e)); }
    finally { transfers.delete(id); }
  }
  async transfer(from, to) {
    const sel = from.selected(); if (!sel.length) return toast('Select files in the other pane first');
    for (const f of sel) {
      if (from.remote && (/[\\/]/.test(f.name) || f.name === '..' || f.name === '.')) { toast(`Skipped unsafe file name from server: ${f.name}`, 'error'); continue; }
      if (from.remote) await this.runTransfer('down', posix.join(from.path, f.name), await native.call('localJoin', to.path, f.name), f.name);
      else await this.runTransfer('up', await native.call('localJoin', from.path, f.name), posix.join(to.path, f.name), f.name);
    }
    to.go(to.path);
  }
  async dispose() { this.disposed = true; if (this.connId) await native.call('closeConn', this.connId).catch(() => {}); this.el.remove(); }
}
