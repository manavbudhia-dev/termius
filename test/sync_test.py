import time, sys
from playwright.sync_api import sync_playwright

URL = 'http://127.0.0.1:5173/'
SERVER = 'http://127.0.0.1:8787'
OUT = '/tmp/shots'
errors = []
stamp = str(int(time.time()))

def new_device(b, mobile=False):
    ctx = b.new_context(viewport={'width': 412, 'height': 860} if mobile else {'width': 1360, 'height': 840}, bypass_csp=True, has_touch=mobile)
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL)
    pg.fill('input[placeholder="Master password"]', 'localpass1'); pg.fill('input[placeholder="Repeat password"]', 'localpass1')
    pg.click('text=Create vault'); pg.wait_for_selector('.sidebar')
    return pg

def goto(pg, label):
    if pg.locator('.nav').count(): pg.click(f'.nav:has-text("{label}")')
    else:
        short = {'Sync & Teams': 'Sync', 'Servers': 'Servers'}.get(label)
        if short: pg.click(f'.sidebar button:has-text("{short}")')
        else: pg.click('.sidebar button:has-text("More")'); pg.click(f'.popmenu button:has-text("{label}")')

def account(pg, email, create):
    goto(pg, 'Sync & Teams')
    f = pg.locator('.view section').first
    f.locator('input').nth(0).fill(SERVER); f.locator('input').nth(1).fill(email); f.locator('input').nth(2).fill('accountpass1')
    pg.click('button:has-text("Create account")' if create else 'button:has-text("Sign in")')
    pg.wait_for_selector('text=Your key fingerprint', timeout=30000)
    pg.wait_for_selector('.sync-ok', timeout=30000)

def add_host(pg, label, addr):
    pg.click('text=Add a server step by step') if pg.locator('.welcome-card').count() else pg.click('.view-head .btn.primary')
    m = pg.locator('.modal')
    m.locator('input[placeholder="e.g. My Oracle server (optional)"]').fill(label); m.locator('input[placeholder^="e.g. 152"]').fill(addr); m.locator('input[placeholder^="e.g. 152"]').press('End'); m.locator('input[placeholder^="e.g. 152"]').type(':2222')
    m.locator('input[placeholder="e.g. ubuntu"]').fill('tester'); m.locator('input[type=password]').first.fill('testpass')
    pg.click('.modal-foot .btn:nth-child(2)')

with sync_playwright() as p:
    b = p.chromium.launch()
    alice_email, bob_email = f'alice{stamp}@x.io', f'bob{stamp}@x.io'
    pc = new_device(b)
    account(pc, alice_email, True)
    goto(pc, 'Servers'); add_host(pc, 'Synced server', '127.0.0.1')
    time.sleep(3.5)  # debounce + push
    print('PC dot:', pc.evaluate("document.querySelector('.sync-dot')?.className"), pc.evaluate("document.querySelectorAll('.host-card').length"))
    # alice's phone
    phone = new_device(b, mobile=True)
    account(phone, alice_email, False)
    phone.click('.sidebar button:has-text("Servers")')
    phone.wait_for_selector('.host-card >> text=Synced server', timeout=10000)
    print('OK personal sync PC -> phone')
    # edit on phone, see on PC
    phone.click('.host-card button[title="Edit"]'); phone.locator('.modal input[placeholder="e.g. My Oracle server (optional)"]').fill('Synced server (edited on phone)'); phone.click('.modal .btn.primary')
    time.sleep(3.5)
    goto(pc, 'Sync & Teams'); pc.click('button:has-text("Sync now")'); time.sleep(1.5); goto(pc, 'Servers')
    pc.wait_for_selector('text=edited on phone', timeout=10000)
    print('OK personal sync phone -> PC')

    # bob + team
    bob = new_device(b)
    account(bob, bob_email, True)
    goto(pc, 'Sync & Teams')
    pc.click('button:has-text("New team")'); pc.fill('.modal input', 'Ops'); pc.click('.modal .btn.primary')
    pc.wait_for_selector('.team-card >> text=Ops', timeout=15000)
    pc.click('.team-card button:has-text("Add member")'); pc.fill('.modal input', bob_email); pc.click('.modal .btn.primary')
    pc.wait_for_selector('text=It matches')
    fp_shown = pc.inner_text('.modal code.fp')
    bob_fp = bob.inner_text('.kv code')
    assert fp_shown == bob_fp, (fp_shown, bob_fp)
    pc.click('text=It matches — add')
    pc.wait_for_selector('.member >> text=' + bob_email, timeout=15000)
    print('OK team created, bob added (fingerprints match)')
    # move host into team vault
    goto(pc, 'Servers'); pc.click('.host-card button[title="Edit"]')
    pc.locator('.modal label.field:has-text("Who can use it") select').select_option(label='Shared with team: Ops')
    pc.click('.modal .btn.primary'); time.sleep(3.5)
    goto(bob, 'Sync & Teams'); bob.click('button:has-text("Sync now")'); time.sleep(2)
    print('BOB STATUS:', bob.inner_text('.view section').replace('\n',' | ')[:400], bob.locator('.team-card').count())
    goto(bob, 'Servers')
    bob.wait_for_selector('.host-card >> text=edited on phone', timeout=10000)
    assert bob.locator('.host-card .badge').inner_text().lower() == 'ops'
    print('OK bob sees team host')
    bob.screenshot(path=f'{OUT}/s1_bob_team_host.png')

    # live session share: alice shares, bob joins
    goto(pc, 'Servers'); pc.click('.host-card')
    try: pc.wait_for_selector('text=Trust & connect', timeout=10000)
    except Exception: pc.screenshot(path=f'{OUT}/s_fail.png'); raise
    pc.click('text=Trust & connect')
    time.sleep(2)
    pc.click('.ws-tools button[title="Share session live"]')
    pc.locator('.modal input[type=checkbox]').check()
    pc.click('text=Start sharing')
    pc.wait_for_selector('text=Share code (copied)')
    code = pc.inner_text('.modal code.fp')
    pc.click('.modal .btn.primary')
    goto(bob, 'Sync & Teams')
    bob.fill('input[placeholder="zt1.…"]', code); bob.click('button:has-text("Join")')
    time.sleep(2)
    pc.click('.term-surface'); pc.keyboard.type('echo LIVE_SHARE_$((1+1))\n'); time.sleep(1.5)
    btxt = bob.evaluate("document.querySelector('.term-wrap .xterm-rows').innerText")
    assert 'LIVE_SHARE_2' in btxt, btxt[-300:]
    # bob types (input allowed)
    bob.click('.term-surface'); bob.keyboard.type('echo FROM_BOB\n'); time.sleep(1.5)
    atxt = pc.evaluate("document.querySelector('.term-wrap.focused .xterm-rows, .term-wrap .xterm-rows').innerText")
    assert 'FROM_BOB' in atxt, atxt[-300:]
    bob.screenshot(path=f'{OUT}/s2_bob_viewing_share.png')
    print('OK live session share (view + co-drive)')

    # remove bob -> key rotation; bob loses team
    pc.click('.tab.home'); goto(pc, 'Sync & Teams')
    pc.click('.member:has-text("%s") button' % bob_email); pc.click('.modal .btn.danger')
    time.sleep(3)
    bob.click('.tab.home'); goto(bob, 'Sync & Teams'); bob.click('button:has-text("Sync now")'); time.sleep(2)
    assert bob.locator('.team-card').count() == 0
    goto(bob, 'Servers'); assert bob.locator('text=edited on phone').count() == 0
    # alice still has team data after rotation
    pc.click('button:has-text("Sync now")'); time.sleep(2); goto(pc, 'Servers')
    assert pc.locator('.host-card >> text=edited on phone').count() == 1
    print('OK member removal + key rotation')
    b.close()
print('ERRORS', errors)
