import time
from playwright.sync_api import sync_playwright
errs=[]
with sync_playwright() as p:
    b=p.chromium.launch()
    for mobile in (False, True):
        tag='m' if mobile else 'd'
        ctx=b.new_context(viewport={'width':412,'height':860} if mobile else {'width':1280,'height':820}, device_scale_factor=2 if mobile else 1, bypass_csp=True, has_touch=mobile)
        pg=ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto('http://127.0.0.1:5173/')
        pg.fill('input[placeholder="Master password"]','simplepass1'); pg.fill('input[placeholder="Repeat password"]','simplepass1'); pg.click('text=Create vault')
        pg.wait_for_selector('.welcome-card'); time.sleep(.3); pg.screenshot(path=f'/tmp/shots/{tag}_welcome.png')
        # quick connect: user@host:port, password asked on first login
        pg.fill('.quick input.input', 'tester@127.0.0.1:2222'); pg.keyboard.press('Enter')
        pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect')
        pg.wait_for_selector('text=Log in to tester@127.0.0.1'); pg.fill('.modal input[type=password]','testpass'); pg.click('.modal .btn.primary')
        pg.wait_for_function("!document.querySelector('.term-overlay.show')", timeout=15000); time.sleep(.8)
        pg.keyboard.type('echo QUICK_OK\n'); time.sleep(.8)
        assert 'QUICK_OK' in pg.evaluate("document.querySelector('.term-wrap .xterm-rows').innerText")
        print(tag,'quick connect ok')
        if mobile: pg.click('.ws-head button[title="Back to vault"]')
        else: pg.click('.tab.home')
        # add server form, simple path with key paste
        pg.click('.view-head .btn.primary'); time.sleep(.3)
        pg.screenshot(path=f'/tmp/shots/{tag}_addserver.png')
        pg.fill('.modal input[placeholder^="e.g. 152"]', 'tester@localhost:2222')
        pg.click('.modal input[placeholder="e.g. My Oracle server (optional)"]')
        assert pg.input_value('.modal input[placeholder="e.g. ubuntu"]') == 'tester'
        pg.fill('.modal input[placeholder="e.g. My Oracle server (optional)"]', 'Key box')
        pg.click('.modal .seg button:has-text("SSH key")'); time.sleep(.2)
        pg.screenshot(path=f'/tmp/shots/{tag}_addserver_key.png')
        pg.fill('.modal textarea', open('/tmp/gk_ed25519').read() if __import__('os').path.exists('/tmp/gk_ed25519') else open('/tmp/k1').read())
        pg.click('.modal .btn.primary:has-text("Save & connect")')
        pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect')
        pg.wait_for_function("[...document.querySelectorAll('.term-overlay')].every(o=>!o.classList.contains('show'))", timeout=15000); time.sleep(.8)
        pg.keyboard.type('echo KEY_OK\n'); time.sleep(.8)
        txt=pg.evaluate("[...document.querySelectorAll('.term-wrap')].map(w=>w.querySelector('.xterm-rows').innerText).join('|')")
        assert 'KEY_OK' in txt, txt[-200:]
        print(tag,'save & connect with pasted key ok')
        if mobile: pg.click('.ws-head button[title="Back to vault"]')
        else: pg.click('.tab.home')
        time.sleep(.3); pg.screenshot(path=f'/tmp/shots/{tag}_servers.png')
        ctx.close()
    b.close()
print('errors', errs)
