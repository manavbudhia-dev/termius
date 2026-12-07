import time
from playwright.sync_api import sync_playwright
KEY=open(__import__('sys').argv[1] if len(__import__('sys').argv)>1 else '/tmp/gk_ed25519').read()
errs=[]
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1280,'height':820}, bypass_csp=True); pg=ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:5173/')
    pg.fill('input[placeholder="Master password"]','loginpass1'); pg.fill('input[placeholder="Repeat password"]','loginpass1'); pg.click('text=Create vault')
    pg.wait_for_selector('.welcome-card')
    # 1. quick connect to a key-only style login: no password given -> login dialog -> SSH key -> paste key
    pg.fill('.quick input.input','tester@127.0.0.1:2222'); pg.keyboard.press('Enter')
    pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect')
    pg.wait_for_selector('text=Log in to tester@127.0.0.1')
    st = pg.evaluate("(() => { const s=document.querySelector('.term-overlay.show .spinner'); return [document.body.classList.contains('has-modal'), s ? getComputedStyle(s).animationPlayState : 'none', getComputedStyle(document.querySelector('.overlay')).backdropFilter]; })()")
    print('dialog open: has-modal, spinner, backdrop =', st)
    assert st[0] and st[1] == 'paused' and st[2] in ('none', '')
    pg.screenshot(path='/tmp/shots/login_dialog.png')
    pg.click('.modal .seg button:has-text("SSH key")')
    pg.fill('.modal textarea', KEY); pg.click('.modal .btn.primary')
    pg.wait_for_function("!document.querySelector('.term-overlay.show')", timeout=15000); time.sleep(.6)
    pg.keyboard.type('echo KEYLOGIN_OK\n'); time.sleep(.7)
    assert 'KEYLOGIN_OK' in pg.evaluate("document.querySelector('.term-wrap .xterm-rows').innerText")
    print('ok quick connect -> login with pasted SSH key')
    # key was remembered on the saved server: reconnect needs no dialog
    pg.click('.tab.home'); pg.click('.host-card'); time.sleep(3)
    assert pg.locator('.overlay').count() == 0
    print('ok key remembered for that server')
    # 2. two tabs to the same new server at once -> one login dialog, not two
    pg.click('.tab.home'); pg.fill('.quick input.input','tester@localhost:2222'); pg.keyboard.press('Enter')
    pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect')
    pg.wait_for_selector('text=Log in to tester@localhost')
    pg.evaluate("zealApp.openTerminal(zealApp.tabs[zealApp.tabs.length-1].host)"); time.sleep(2)
    n = pg.locator('.overlay').count(); print('dialogs open with 2 tabs connecting:', n); assert n == 1
    pg.fill('.modal input[type=password] >> nth=0', 'wrongpass'); pg.click('.modal .btn.primary')
    pg.wait_for_selector('text=That did not work'); assert pg.locator('.overlay').count() == 1
    pg.click('.modal .seg button:has-text("Password")')
    pg.fill('.modal input[type=password] >> nth=0', 'testpass'); pg.click('.modal .btn.primary'); time.sleep(3)
    ok = pg.evaluate("[...document.querySelectorAll('.tab')].filter(t=>t.textContent.includes('localhost') && !t.classList.contains('dim')).length")
    print('connected tabs after one shared login:', ok); assert ok == 2
    print('ok one shared dialog, wrong password retry works')
    # 3. double-click "Save & connect" opens one tab
    pg.click('.tab.home'); tabs0 = pg.locator('.tab').count()
    pg.click('.view-head .btn.primary')
    pg.fill('.modal input[placeholder^="e.g. 152"]','tester@127.0.0.1:2222'); pg.fill('.modal input[type=password] >> nth=0','testpass')
    pg.dblclick('.modal .btn.primary:has-text("Save & connect")'); time.sleep(2)
    print('new tabs after double-click:', pg.locator('.tab').count() - tabs0); assert pg.locator('.tab').count() - tabs0 == 1
    print('ok double-click opens one session')
    b.close()
print('errors', errs)
