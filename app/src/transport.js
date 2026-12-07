// Native transport: Electron IPC, Capacitor plugin (Android), or the dev WebSocket bridge.
const listeners = new Set();
let impl;

function makeError(e) {
  const err = new Error(e.message || 'Error');
  Object.assign(err, e);
  return err;
}

if (window.zealNative) {
  impl = {
    kind: 'electron',
    call: async (method, args) => { const r = await window.zealNative.call(method, ...args); if (!r.ok) throw makeError(r.error); return r.result; },
  };
  window.zealNative.onEvent((ev) => listeners.forEach((f) => f(ev)));
} else if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
  const plugin = window.Capacitor.Plugins.ZealSsh;
  impl = {
    kind: 'android',
    call: async (method, args) => {
      try { const r = await plugin.call({ method, args }); return r.result; }
      catch (e) {
        let extra = {};
        try { extra = e.data && typeof e.data === 'object' ? e.data : JSON.parse(e.data || '{}'); } catch {}
        throw makeError({ message: e.message, code: e.code, ...extra });
      }
    },
  };
  plugin.addListener('event', (ev) => {
    // Android sends events batched in {events:[...]} to keep the bridge fast
    if (ev && Array.isArray(ev.events)) ev.events.forEach((x) => listeners.forEach((f) => f(x)));
    else listeners.forEach((f) => f(ev));
  });
} else {
  // Dev bridge
  let ws, ready, idc = 0;
  const pending = new Map();
  const connect = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/bridge`);
    ready = new Promise((res) => ws.addEventListener('open', res, { once: true }));
    ws.addEventListener('message', (m) => {
      const msg = JSON.parse(m.data);
      if (msg.ev) return listeners.forEach((f) => f(msg.ev));
      const p = pending.get(msg.id); if (!p) return;
      pending.delete(msg.id);
      msg.ok ? p.res(msg.result) : p.rej(makeError(msg.error));
    });
  };
  connect();
  impl = {
    kind: 'web',
    call: async (method, args) => { await ready; const id = ++idc; ws.send(JSON.stringify({ id, method, args })); return new Promise((res, rej) => pending.set(id, { res, rej })); },
  };
}

export const native = {
  kind: impl.kind,
  /** Speech-to-text (Android only). Resolves to the recognised text. */
  voice: impl.kind === 'android' ? async (opts = {}) => (await window.Capacitor.Plugins.ZealSsh.listen(opts)).text : null,
  call: (method, ...args) => impl.call(method, args),
  on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
};
export const isMobileDevice = () => impl.kind === 'android' || matchMedia('(max-width: 760px)').matches;
