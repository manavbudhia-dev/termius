'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { SshCore } = require('../core/ssh-core');

const core = new SshCore();
let win;

// ---- app config (read before the app is ready) ----
const appConfigFile = () => path.join(app.getPath('userData'), 'app-config.json');
function readAppConfig() { try { return JSON.parse(fs.readFileSync(appConfigFile(), 'utf8')); } catch { return {}; } }
const appConfig = readAppConfig();
// On Windows, GPU compositing can draw the window twice (ghosted/doubled text) when it isn't maximized,
// especially with two monitors at different scaling. The terminal renders fine without the GPU, so
// hardware acceleration is off by default there; it can be turned back on in Settings.
const hwAccel = appConfig.hardwareAcceleration ?? (process.platform !== 'win32');
if (!hwAccel) app.disableHardwareAcceleration();

const CORE_METHODS = new Set([
  'openConn', 'closeConn', 'shell', 'write', 'resize', 'closeShell', 'exec',
  'sftpRealpath', 'sftpList', 'sftpStat', 'sftpMkdir', 'sftpRmdir', 'sftpUnlink', 'sftpRename', 'sftpChmod',
  'sftpRemoveRecursive', 'sftpReadFile', 'sftpWriteFile', 'sftpDownload', 'sftpUpload',
  'localHome', 'localList', 'localJoin', 'localParent', 'localMkdir', 'localRemove', 'localRename', 'readSshConfig', 'readLocalFile',
  'forwardStart', 'forwardStop', 'listForwards', 'http', 'platform', 'resolveHost', 'probeTcp',
]);

const secureFile = () => path.join(app.getPath('userData'), 'secure.json');
function readSecure() { try { return JSON.parse(fs.readFileSync(secureFile(), 'utf8')); } catch { return {}; } }

const extra = {
  async pickFiles({ directory = false } = {}) {
    const r = await dialog.showOpenDialog(win, { properties: directory ? ['openDirectory'] : ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  },
  async pickFolder() {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  },
  async saveText({ name, text }) {
    const r = await dialog.showSaveDialog(win, { defaultPath: name });
    if (r.canceled) return false;
    fs.writeFileSync(r.filePath, text); return r.filePath;
  },
  async secureSet({ key, value }) {
    const all = readSecure();
    if (value == null) delete all[key];
    else all[key] = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(value).toString('base64') : null;
    fs.writeFileSync(secureFile(), JSON.stringify(all));
    return safeStorage.isEncryptionAvailable();
  },
  async secureGet({ key }) {
    const v = readSecure()[key];
    if (!v || !safeStorage.isEncryptionAvailable()) return null;
    try { return safeStorage.decryptString(Buffer.from(v, 'base64')); } catch { return null; }
  },
  async getAppConfig() { return { hardwareAcceleration: hwAccel, platform: process.platform }; },
  async setAppConfig(patch = {}) {
    const next = { ...readAppConfig(), ...patch };
    fs.writeFileSync(appConfigFile(), JSON.stringify(next));
    if ('hardwareAcceleration' in patch && patch.hardwareAcceleration !== hwAccel) {
      app.relaunch();
      setTimeout(() => { if (win && !win.isDestroyed()) win.close(); else app.quit(); }, 300); // close() saves the vault first
    }
    return next;
  },
  async openExternal({ url }) { if (/^https?:\/\//.test(url)) await shell.openExternal(url); return true; },
};

ipcMain.handle('core', async (_e, method, args) => {
  try {
    if (CORE_METHODS.has(method)) return { ok: true, result: await core[method](...(args || [])) };
    if (extra[method]) return { ok: true, result: await extra[method](...(args || [])) };
    throw Object.assign(new Error(`Unknown method ${method}`), { code: 'NO_METHOD' });
  } catch (e) {
    return { ok: false, error: { message: e.message, code: e.code, fingerprint: e.fingerprint, keyType: e.keyType, host: e.host, port: e.port } };
  }
});

core.on('event', (ev) => { if (win && !win.isDestroyed()) win.webContents.send('core-event', ev); });

// Keep the main process (and every open SSH session) alive if a stray socket error slips through.
process.on('uncaughtException', (e) => console.error('[zealterm] uncaught', e));
process.on('unhandledRejection', (e) => console.error('[zealterm] unhandled rejection', e));

let allowClose = false;
ipcMain.on('closing-done', () => { allowClose = true; if (win && !win.isDestroyed()) win.close(); });

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 500,
    backgroundColor: '#0f1117', title: 'ZealTerm',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, '..', 'app', 'dist', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Give the renderer a moment to write pending vault edits and session logs before closing
  win.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault();
    win.webContents.send('app-closing');
    setTimeout(() => { allowClose = true; if (!win.isDestroyed()) win.close(); }, 2500);
  });
}

Menu.setApplicationMenu(Menu.buildFromTemplate([
  ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
  { role: 'editMenu' },
  { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
]));

// One instance only: two windows on the same profile would overwrite each other's vault.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => { core.closeAll(); if (process.platform !== 'darwin') app.quit(); });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) { allowClose = false; createWindow(); } });
}
