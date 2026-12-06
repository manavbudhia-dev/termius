'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('zealNative', {
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return null; } },
  call: (method, ...args) => ipcRenderer.invoke('core', method, args),
  onAppClosing: (fn) => {
    ipcRenderer.on('app-closing', async () => {
      try { await Promise.race([fn(), new Promise((r) => setTimeout(r, 2000))]); } finally { ipcRenderer.send('closing-done'); }
    });
  },
  onEvent: (fn) => {
    const h = (_e, ev) => fn(ev);
    ipcRenderer.on('core-event', h);
    return () => ipcRenderer.removeListener('core-event', h);
  },
});
