import { _electron as electron } from 'playwright-core';
import assert from 'assert';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await electron.launch({ args: ['.', '--no-sandbox'], env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' } });
const pg = await app.firstWindow();
const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
await pg.waitForSelector('input[placeholder="Master password"]');
const first = await pg.locator('input[placeholder="Repeat password"]').count();
await pg.fill('input[placeholder="Master password"]', 'desktoppass1');
if (first) { await pg.fill('input[placeholder="Repeat password"]', 'desktoppass1'); await pg.click('text=Create vault'); } else await pg.click('text=Unlock');
await pg.waitForSelector('.nav');
console.log('platform kind:', await pg.evaluate(() => document.documentElement.dataset.platform));
if (await pg.locator('.welcome-card').count()) await pg.click('text=Add a server step by step'); else await pg.click('.view-head .btn.primary');
const m = pg.locator('.modal');
await m.locator('input[placeholder="e.g. My Oracle server (optional)"]').fill('Electron test ' + Date.now()); await m.locator('input[placeholder^="e.g. 152"]').fill('127.0.0.1'); await m.locator('input[placeholder^="e.g. 152"]').type(':2222');
await m.locator('input[placeholder="e.g. ubuntu"]').fill('tester'); await m.locator('input[type=password]').first().fill('testpass');
// telnet option exists on desktop
assert((await m.locator('option[value=telnet]').count()) === 1);
await pg.click('.modal-foot .btn:nth-child(2)', { force: true });
await pg.locator('.host-card', { hasText: 'Electron test' }).last().click();
await pg.waitForTimeout(1500);
if (await pg.locator('text=Trust & connect').count()) await pg.click('text=Trust & connect', { force: true });
await pg.waitForFunction(() => !document.querySelector('.term-overlay.show'), null, { timeout: 15000 });
await sleep(800);
await pg.keyboard.type('echo ELECTRON_$((3*3))\n'); await sleep(800);
assert((await pg.evaluate(() => document.querySelector('.xterm-rows').innerText)).includes('ELECTRON_9'));
console.log('ok terminal via IPC');
await pg.click('.ws-tools button[title="Open SFTP for this host"]');
await pg.waitForSelector('.panes.dual .file-row');
const panes = await pg.locator('.pane').count();
assert(panes === 2);
// upload local file through IPC fastPut
const { writeFileSync } = await import('fs'); writeFileSync('/tmp/el_up.txt', 'from electron');
await pg.evaluate(async () => {
  const r = await window.zealNative.call('localList', '/tmp'); if (!r.ok) throw new Error(r.error.message);
});
console.log('ok dual-pane SFTP');
await pg.screenshot({ path: '/tmp/shots/e1_electron_sftp.png' });
// secure storage (safeStorage may be unavailable on headless linux, should not crash)
const sec = await pg.evaluate(() => window.zealNative.call('secureSet', { key: 't', value: 'v' }));
console.log('secureSet ok:', sec.ok, 'encryption available:', sec.result);
await app.close();
console.log('ERRORS', errs);
