import sys, time
from playwright.sync_api import sync_playwright

URL = 'http://127.0.0.1:5173/'
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/shots'
import os; os.makedirs(OUT, exist_ok=True)
errors = []

def run(p, mobile=False):
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 412, 'height': 860} if mobile else {'width': 1360, 'height': 840}, device_scale_factor=2 if mobile else 1, has_touch=mobile, bypass_csp=True)
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(('pageerror', str(e))))
    pg.on('console', lambda m: m.type == 'error' and errors.append(('console', m.text)))
    tag = 'm' if mobile else 'd'
    pg.goto(URL)
    pg.fill('input[placeholder="Master password"]', 'supersecret1')
    pg.fill('input[placeholder="Repeat password"]', 'supersecret1')
    pg.screenshot(path=f'{OUT}/{tag}0_lock.png')
    pg.click('text=Create vault')
    try: pg.wait_for_selector('.sidebar', timeout=20000)
    except Exception:
        pg.screenshot(path=f'{OUT}/{tag}_fail0.png'); print('BODY:', pg.evaluate("document.body.innerText.slice(0,300)"), errors); raise
    # first host from the welcome screen
    pg.click('text=Add a server step by step')
    m = pg.locator('.modal')
    m.locator('input[placeholder="e.g. My Oracle server (optional)"]').fill('Local test box')
    m.locator('input[placeholder^="e.g. 152"]').fill('127.0.0.1')
    m.locator('input[placeholder^="e.g. 152"]').press('End'); m.locator('input[placeholder^="e.g. 152"]').type(':2222')
    m.locator('details.more summary').click()
    m.locator('input[placeholder="prod, web"]').fill('lab, test')
    m.locator('input[placeholder="e.g. ubuntu"]').fill('tester')
    m.locator('input[type=password]').first.fill('testpass')
    pg.click('.modal-foot .btn:nth-child(2)')
    pg.wait_for_selector('.host-card')
    # a folder (group) from the ⋯ menu
    pg.click('.view-head button[title^="More"]'); pg.click('.popmenu button:has-text("New folder")')
    pg.fill('.modal input >> nth=0', 'Production')
    pg.click('.modal .btn.primary')
    # second host, for split/broadcast
    pg.click('.view-head .btn.primary')
    m = pg.locator('.modal')
    m.locator('input[placeholder="e.g. My Oracle server (optional)"]').fill('Second box'); m.locator('input[placeholder^="e.g. 152"]').fill('localhost'); m.locator('input[placeholder^="e.g. 152"]').press('End'); m.locator('input[placeholder^="e.g. 152"]').type(':2222')
    m.locator('input[placeholder="e.g. ubuntu"]').fill('tester'); m.locator('input[type=password]').first.fill('testpass')
    pg.click('.modal-foot .btn:nth-child(2)')
    time.sleep(0.3)
    pg.screenshot(path=f'{OUT}/{tag}1_hosts.png')
    # connect
    pg.click('.host-card >> text=Local test box')
    try: pg.wait_for_selector('text=Verify host', timeout=8000)
    except Exception:
        pg.screenshot(path=f'{OUT}/{tag}_fail.png'); raise
    pg.screenshot(path=f'{OUT}/{tag}2_hostkey.png')
    pg.click('text=Trust & connect')
    pg.wait_for_function("document.querySelector('.term-overlay') && !document.querySelector('.term-overlay.show')", timeout=15000)
    time.sleep(0.8)
    pg.keyboard.type('echo ZT_$((6*7)) && uname -s\n')
    time.sleep(1)
    txt = pg.evaluate("[...document.querySelectorAll('.xterm-rows')].map(e=>e.innerText).join('\\n')")
    assert 'ZT_42' in txt, txt[-500:]
    # autocomplete suggestion from history
    pg.keyboard.type('ech')
    time.sleep(0.3)
    sug = pg.locator('.suggest-bar.show .chip').count()
    assert sug >= 1, 'no autocomplete suggestion'
    pg.screenshot(path=f'{OUT}/{tag}3_terminal.png')
    pg.keyboard.press('Control+c')
    if not mobile:
        # open 2nd host -> split + broadcast
        pg.click('.tab.home')
        pg.click('.host-card >> text=Second box')
        pg.wait_for_selector('text=Verify host'); pg.click('text=Trust & connect')
        time.sleep(2)
        pg.click('.tool:has-text("Split")')
        pg.click('.tool:has-text("Broadcast")')
        time.sleep(0.5)
        pg.keyboard.type('echo BROADCAST_OK\n')
        time.sleep(1)
        rows = pg.evaluate("[...document.querySelectorAll('.term-wrap')].map(w=>w.querySelector('.xterm-rows').innerText)")
        assert len(rows) == 2 and all('BROADCAST_OK' in r for r in rows), rows
        pg.screenshot(path=f'{OUT}/{tag}4_split_broadcast.png')
        pg.click('.tool:has-text("Broadcast")'); pg.click('.tool:has-text("Split")')
    # SFTP
    if mobile:
        pg.click('.ws-tools button[title="Open SFTP for this host"]')
    else:
        pg.click('.ws-tools button[title="Open SFTP for this host"]')
    pg.wait_for_selector('.file-row', timeout=15000)
    time.sleep(0.6)
    pg.screenshot(path=f'{OUT}/{tag}5_sftp.png')
    # back to vault: keychain generate key
    if mobile:
        pg.click('.ws-head button[title="Back to vault"]')
        pg.click('.sidebar button:has-text("Keys")')
    else:
        pg.click('.tab.home'); pg.click('.nav:has-text("Keys & logins")')
    pg.click('.view-head .btn.primary')
    pg.fill('.modal input >> nth=0', 'laptop key')
    pg.click('.modal .btn.primary')
    pg.wait_for_selector('.card-sub.mono')
    pg.screenshot(path=f'{OUT}/{tag}6_keychain.png')
    # snippets: create + run on host in background
    if mobile:
        pg.click('.sidebar button:has-text("Commands")')
    else:
        pg.click('.nav:has-text("Saved commands")')
    pg.click('.view-head .btn.primary')
    pg.fill('.modal input >> nth=0', 'Who and where')
    pg.fill('.modal textarea', 'echo "${greeting} from $(hostname)"; whoami')
    pg.click('.modal .btn.primary')
    pg.click('.card button[title="Run"]')
    pg.locator('.modal .check-list input').first.check()
    pg.click('.modal .btn.primary')
    pg.fill('.modal input >> nth=0', 'hello')
    pg.click('.modal .btn.primary')
    pg.wait_for_selector('.exec-box.ok', timeout=15000)
    out = pg.inner_text('.exec-out')
    assert 'hello from' in out and 'tester' in out, out
    pg.screenshot(path=f'{OUT}/{tag}7_snippet_run.png')
    pg.keyboard.press('Escape')
    if not mobile:
        # port forward rule L -> 2222 via host, then check its running state
        pg.click('.nav:has-text("Port forwarding")')
        pg.click('.view-head .btn.primary')
        m = pg.locator('.modal')
        m.locator('input[placeholder="Postgres on prod"]').fill('ssh loop')
        m.locator('input[placeholder="5432"]').nth(0).fill('42022')
        m.locator('input[placeholder="5432"]').nth(1).fill('2222')
        pg.click('.modal .btn.primary')
        pg.click('.card .btn:has-text("Start")')
        pg.wait_for_selector('.card .btn:has-text("Stop")', timeout=15000)
        pg.screenshot(path=f'{OUT}/{tag}8_forwards.png')
        pg.click('.nav:has-text("Settings")'); time.sleep(0.3)
        pg.screenshot(path=f'{OUT}/{tag}9_settings.png', full_page=True)
        pg.click('.nav:has-text("Trusted servers")'); time.sleep(0.2)
        assert pg.locator('.trow').count() >= 1
        # lock + unlock
        pg.click('.nav:has-text("Lock")')
        pg.fill('input[placeholder="Master password"]', 'supersecret1'); pg.click('text=Unlock')
        pg.wait_for_selector('.nav:has-text("Servers")')
        pg.click('.nav:has-text("Servers")')
        assert pg.locator('.host-card').count() == 2 or pg.locator('.group-card').count() == 1
    b.close()

with sync_playwright() as p:
    run(p, mobile=False)
    print('desktop flow OK')
    run(p, mobile=True)
    print('mobile flow OK')
print('ERRORS:', errors)
