// Tiny DOM helpers: h(), modals, toasts, forms.
// replaceChildren() that ignores null/false (lets views use `cond ? el : null`)
{ const orig = Element.prototype.replaceChildren; Element.prototype.replaceChildren = function (...c) { return orig.apply(this, c.flat(Infinity).filter((x) => x != null && x !== false)); }; }
export function h(tag, attrs, ...children) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

const ICONS = {
  server: 'M4 5h16v5H4zM4 14h16v5H4zM7 7.5h.01M7 16.5h.01',
  key: 'M15 7a4 4 0 1 1-3.9 4.9L4 19v-3h2v-2h2l1.1-1.1A4 4 0 0 1 15 7zm1 2h.01',
  plug: 'M9 7V3m6 4V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4',
  code: 'M8 8l-4 4 4 4M16 8l4 4-4 4M14 5l-4 14',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  log: 'M6 3h9l3 3v15H6zM9 9h6M9 13h6M9 17h4',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 3.5a4 4 0 0 1 0 7.5M22 21v-1a6 6 0 0 0-4-5.6',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6L6 18', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3',
  folder: 'M3 6h6l2 2h10v11H3z', file: 'M6 3h8l4 4v14H6zM14 3v4h4', up: 'M12 19V5M5 12l7-7 7 7', refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  upload: 'M12 16V4M6 10l6-6 6 6M4 20h16', download: 'M12 4v12M6 10l6 6 6-6M4 20h16', trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', copy: 'M9 9h11v11H9zM5 15V4h11', play: 'M7 4l13 8-13 8z', stop: 'M6 6h12v12H6z',
  terminal: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5', sftp: 'M3 7h7l2 2h9v10H3zM12 17v-5M9.5 14.5L12 12l2.5 2.5',
  split: 'M4 4h16v16H4zM12 4v16', broadcast: 'M12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  sparkle: 'M12 3l2 5.5L19.5 10 14 12l-2 5.5L10 12 4.5 10 10 8.5zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  share: 'M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4', menu: 'M4 6h16M4 12h16M4 18h16', more: 'M12 6h.01M12 12h.01M12 18h.01',
  cloud: 'M7 18a5 5 0 1 1 .9-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 8z', check: 'M5 12l5 5L20 7', tag: 'M3 3h8l10 10-8 8L3 11zM7.5 7.5h.01',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
  chevron: 'M9 6l6 6-6 6', gauge: 'M4 18a8 8 0 1 1 16 0M12 18l4-6M12 18h.01', rocket: 'M5 15c-1 1-2 4-2 6 2 0 5-1 6-2M9 15l-3-3 6-7c3-2 6-2 8-2 0 2 0 5-2 8l-7 6zM15 9h.01', mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3', bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0', archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4', robot: 'M12 3v3M6 8h12v10H6zM9 12h.01M15 12h.01M9 16h6M3 12v3M21 12v3', star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z', back: 'M15 6l-6 6 6 6', bolt: 'M13 2L4 14h7l-1 8 9-12h-7z',
};
export function icon(name, size = 18) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.8');
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.classList.add('ico');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICONS[name] || ICONS.file); s.appendChild(p);
  return s;
}
export const btn = (label, onClick, cls = '', ico) => h('button.btn' + (cls ? '.' + cls.split(' ').join('.') : ''), { onclick: onClick, type: 'button' }, ico ? icon(ico, 16) : null, label ? h('span', label) : null);
export const iconBtn = (ico, title, onClick, cls = '') => h('button.icon-btn' + (cls ? '.' + cls : ''), { onclick: onClick, title, 'aria-label': title, type: 'button' }, icon(ico));

let toastHost;
export function toast(msg, kind = 'info', ms = 3200) {
  toastHost = toastHost || document.body.appendChild(h('div.toasts'));
  const t = h('div.toast.' + kind, msg);
  toastHost.appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

export function modal(title, body, actions = [], { wide = false, onClose } = {}) {
  return new Promise((resolve) => {
    let closed = false, busy = false;
    const close = (v) => {
      if (closed) return; closed = true;
      overlay.remove(); document.removeEventListener('keydown', onKey);
      if (!document.querySelector('.overlay')) document.body.classList.remove('has-modal');
      onClose && onClose(); resolve(v);
    };
    const onKey = (e) => { if (e.key === 'Escape' && [...document.querySelectorAll('.overlay')].pop() === overlay) close(null); };
    // ignore double clicks: "Save & connect" clicked twice must not open two sessions
    const foot = h('div.modal-foot', actions.map((a) => btn(a.label, async (ev) => {
      if (busy || closed) return;
      if (!a.onClick) return close(a.value);
      busy = true; foot.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try { const r = await a.onClick(); if (r !== false) close(r === undefined ? a.value : r); }
      finally { busy = false; if (!closed) foot.querySelectorAll('button').forEach((b) => { b.disabled = false; }); }
    }, a.cls || '')));
    const box = h('div.modal' + (wide ? '.wide' : ''), h('div.modal-head', h('h3', title), iconBtn('x', 'Close', () => close(null))), h('div.modal-body', body), actions.length ? foot : null);
    const overlay = h('div.overlay', { onmousedown: (e) => { if (e.target === overlay) close(null); } }, box);
    document.body.appendChild(overlay);
    document.body.classList.add('has-modal');
    document.addEventListener('keydown', onKey);
    setTimeout(() => { if (box.contains(document.activeElement)) return; const f = box.querySelector('input:not([type=checkbox]),textarea,select'); f && f.focus(); }, 30);
    box._close = close;
  });
}

export const confirmDlg = (title, text, okLabel = 'Confirm', danger = false) =>
  modal(title, h('p.muted', text), [{ label: 'Cancel', value: false }, { label: okLabel, value: true, cls: danger ? 'danger' : 'primary' }]);

export async function promptDlg(title, label, value = '', { type = 'text', placeholder = '' } = {}) {
  const inp = h('input.input', { type, value, placeholder, onkeydown: (e) => { if (e.key === 'Enter') inp.closest('.modal').querySelector('.btn.primary').click(); } });
  const r = await modal(title, h('label.field', h('span', label), inp), [{ label: 'Cancel', value: null }, { label: 'OK', cls: 'primary', onClick: () => inp.value }]);
  return r;
}

/** Declarative form. fields: [{key,label,type,options,placeholder,hint,rows,show(values)}] */
export function form(fields, values = {}) {
  const els = {};
  const root = h('div.form');
  const refresh = () => { for (const f of fields) if (f.show) els[f.key].wrap.style.display = f.show(read()) ? '' : 'none'; };
  const read = () => {
    const out = { ...values };
    for (const f of fields) {
      const e = els[f.key]; if (!e) continue;
      if (f.type === 'checkbox') out[f.key] = e.input.checked;
      else if (f.type === 'number') out[f.key] = e.input.value === '' ? '' : Number(e.input.value);
      else if (f.type === 'tags') out[f.key] = e.input.value.split(',').map((s) => s.trim()).filter(Boolean);
      else out[f.key] = e.input.value;
    }
    return out;
  };
  for (const f of fields) {
    if (f.type === 'section') { root.appendChild(h('div.form-section', f.label)); continue; }
    let input;
    const v = values[f.key];
    if (f.type === 'select') input = h('select.input', { onchange: refresh }, (typeof f.options === 'function' ? f.options() : f.options).map((o) => h('option', { value: o.value, selected: String(o.value) === String(v ?? '') }, o.label)));
    else if (f.type === 'textarea') input = h('textarea.input' + (f.mono ? '.mono' : ''), { rows: f.rows || 4, placeholder: f.placeholder || '', spellcheck: false }, v ?? '');
    else if (f.type === 'checkbox') input = h('input', { type: 'checkbox', checked: !!v, onchange: refresh });
    else input = h('input.input', { type: f.type === 'tags' ? 'text' : (f.type || 'text'), value: f.type === 'tags' ? (v || []).join(', ') : (v ?? ''), placeholder: f.placeholder || '', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, oninput: refresh });
    const wrap = f.type === 'checkbox'
      ? h('label.field.check', input, h('span', f.label), f.hint ? h('small.muted', f.hint) : null)
      : h('label.field', h('span', f.label), input, f.hint ? h('small.muted', f.hint) : null);
    els[f.key] = { input, wrap };
    root.appendChild(wrap);
  }
  setTimeout(refresh);
  return { el: root, read, els };
}

export function fmtBytes(n) { if (n == null) return ''; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return `${n.toFixed(i ? 1 : 0)} ${u[i]}`; }
export function fmtDate(ms) { if (!ms) return ''; const d = new Date(ms); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
export function copyText(t) { navigator.clipboard?.writeText(t).then(() => toast('Copied'), () => toast('Copy failed', 'error')); }
export function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
