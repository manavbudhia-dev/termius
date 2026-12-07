import time, subprocess, sys
from playwright.sync_api import sync_playwright

URL = 'http://127.0.0.1:5173/'
results = []

def tester_sessions():
    out = subprocess.run("ps -u tester -o comm= | grep -c sshd", shell=True, capture_output=True, text=True).stdout.strip()
    return int(out or 0)

def new_vault(pg, pw='firstpass1'):
    pg.goto(URL)
    pg.fill('input[placeholder="Master password"]', pw); pg.fill('input[placeholder="Repeat password"]', pw)
    pg.click('text=Create vault'); pg.wait_for_selector('.nav')

def add_host(pg, label, port='2222'):
    pg.click('.nav:has-text("Servers")'); time.sleep(0.2)
    pg.click('text=Add a server step by step') if pg.locator('.welcome-card').count() else pg.click('.view-head .btn.primary')
    m = pg.locator('.modal')
    m.locator('input[placeholder="e.g. My Oracle server (optional)"]').fill(label); m.locator('input[placeholder^="e.g. 152"]').fill('127.0.0.1')
    m.locator('input[placeholder^=\"e.g. 152\"]').type(':' + port); m.locator('input[placeholder="e.g. ubuntu"]').fill('tester'); m.locator('input[type=password]').first.fill('testpass')
    pg.click('.modal-foot .btn:nth-child(2)')

def unlock(pg, pw):
    pg.fill('input[placeholder="Master password"]', pw); pg.click('text=Unlock')

# slow TCP proxy: delays the SSH handshake so we can close the tab mid-connect
proxy = subprocess.Popen(['node', '-e', """
const net=require('net');net.createServer(c=>{c.pause();setTimeout(()=>{const s=net.connect(2222,'127.0.0.1');c.pipe(s).pipe(c);c.resume();s.on('error',()=>c.destroy());c.on('error',()=>s.destroy());},1500)}).listen(2223);
"""])
time.sleep(0.5)

try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 1300, 'height': 820}, bypass_csp=True); pg = ctx.new_page()
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        new_vault(pg)

        # A. edit then lock immediately: the edit must survive
        add_host(pg, 'Saved before lock')
        pg.click('.nav:has-text("Lock")')
        pg.wait_for_selector('input[placeholder="Master password"]')
        unlock(pg, 'firstpass1'); pg.wait_for_selector('.nav')
        pg.click('.nav:has-text("Servers")')
        assert pg.locator('.host-card >> text=Saved before lock').count() == 1, 'edit lost on immediate lock'
        results.append('ok edit made right before Lock is saved')

        # B. change master password, add an item, lock: new password opens it, old one doesn't
        pg.click('.nav:has-text("Settings")'); pg.click('button:has-text("Change master password")')
        pg.fill('.modal input', 'secondpass2'); pg.click('.modal .btn.primary')
        pg.fill('.modal input', 'secondpass2'); pg.click('.modal .btn.primary')
        pg.wait_for_selector('text=Master password changed')
        add_host(pg, 'After password change')
        pg.click('.nav:has-text("Lock")'); pg.wait_for_selector('input[placeholder="Master password"]')
        unlock(pg, 'firstpass1'); pg.wait_for_selector('text=Wrong password')
        unlock(pg, 'secondpass2'); pg.wait_for_selector('.nav')
        pg.click('.nav:has-text("Servers")')
        assert pg.locator('.host-card >> text=After password change').count() == 1
        results.append('ok password change is consistent (old rejected, new opens latest data)')

        # D. a password typed at a hidden prompt is not stored in history or suggested
        pg.click('.host-card >> text=Saved before lock')
        pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect')
        pg.wait_for_function("!document.querySelector('.term-overlay.show')", timeout=15000); time.sleep(0.8)
        pg.keyboard.type("read -s -p 'Password: ' pw; echo; echo got-${#pw}\n"); time.sleep(0.6)
        pg.keyboard.type('hunter2secret\n'); time.sleep(0.6)
        pg.keyboard.type('echo visible-command\n'); time.sleep(0.6)
        pg.keyboard.type('hunt'); time.sleep(0.3)
        assert pg.locator('.suggest-bar.show .chip').count() == 0, 'secret suggested by autocomplete'
        pg.keyboard.press('Control+u'); pg.keyboard.type('echo vis'); time.sleep(0.3)
        assert pg.locator('.suggest-bar.show .chip').count() >= 1, 'normal history no longer suggested'
        pg.keyboard.press('Control+c')
        results.append('ok hidden-prompt password kept out of history; normal commands still suggested')
        pg.click('.tab.on .tab-x'); time.sleep(1.5)

        # E. close a tab while it is still connecting: no SSH session may be left running
        add_host(pg, 'Slow host', '2223')
        pg.click('.host-card >> text=Slow host'); pg.wait_for_selector('text=Trust & connect', timeout=15000); pg.click('text=Trust & connect')
        pg.wait_for_function("!document.querySelector('.term-overlay.show')", timeout=20000)
        pg.click('.tab.on .tab-x'); time.sleep(2)
        base = tester_sessions()
        pg.click('.host-card >> text=Slow host'); time.sleep(0.4)
        pg.click('.tab.on .tab-x')        # closed during the 1.5 s handshake delay
        time.sleep(5)
        after = tester_sessions()
        assert after <= base, f'leaked SSH session: {base} -> {after}'
        results.append(f'ok closing a tab mid-connect leaves no session (sshd sessions {base} -> {after})')

        # C. auto-lock removes open dialogs that may show secrets
        pg.click('.nav:has-text("Settings")')
        f = pg.locator('label.field:has-text("Auto-lock") input'); f.fill('0.04'); pg.click('.view-head .btn.primary'); time.sleep(0.3)
        pg.click('.nav:has-text("Keys & logins")'); pg.click('button:has-text("Import")')
        pg.fill('.modal textarea >> nth=0', '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n')
        time.sleep(4)
        assert pg.locator('input[placeholder="Master password"]').count() == 1, 'did not auto-lock'
        assert pg.locator('.overlay').count() == 0, 'secret dialog left on lock screen'
        results.append('ok auto-lock closes open dialogs')
        print('page errors:', errs)
        b.close()
finally:
    proxy.kill()
print('\n'.join(results))
