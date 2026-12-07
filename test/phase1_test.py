# Phase 1: dashboard, fix-this-error, connection doctor. Needs sshd on :2222 (tester/testpass) and the fake docker.
import time, subprocess
from playwright.sync_api import sync_playwright
URL = 'http://127.0.0.1:5173/'
listeners = subprocess.Popen(['python3', '-c', """
import socket,time
a=socket.socket(); a.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR,1); a.bind(('127.0.0.1',3010)); a.listen()
b=socket.socket(); b.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR,1); b.bind(('0.0.0.0',5678)); b.listen()
time.sleep(300)"""])
errs = []; out = []
def add_host(pg, name, addr, pw='testpass'):
    pg.click('text=Add a server step by step') if pg.locator('.welcome-card').count() else pg.click('.view-head .btn.primary')
    m = pg.locator('.modal')
    m.locator('input[placeholder^="e.g. 152"]').fill(addr)
    m.locator('input[placeholder="e.g. My Oracle server (optional)"]').fill(name)
    m.locator('input[type=password]').first.fill(pw)
    pg.click('.modal-foot .btn:nth-child(2)'); time.sleep(0.3)
try:
  with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 1360, 'height': 900}, bypass_csp=True); pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(URL); pg.fill('input[placeholder="Master password"]', 'phase1pass'); pg.fill('input[placeholder="Repeat password"]', 'phase1pass'); pg.click('text=Create vault')
    pg.wait_for_selector('.welcome-card')
    add_host(pg, 'Lab', 'tester@127.0.0.1:2222')
    # ---- dashboard
    pg.click('.host-card button[title="Dashboard"]')
    pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect')
    pg.wait_for_selector('.gauges', timeout=20000); time.sleep(0.5)
    txt = pg.inner_text('.dash-wrap')
    assert 'n8n' in txt and 'clinic-token' in txt and 'old-worker' in txt, txt[:500]
    assert 'Container "old-worker" crashed' in txt, 'crash alert missing'
    ports = pg.inner_text('.ports')
    assert '3010' in ports and 'clinic-token' in ports and '5678' in ports and '22' in ports, ports
    assert 'Public' in ports and 'Local only' in ports
    pg.screenshot(path='/tmp/shots/p1_dashboard.png', full_page=True)
    out.append('ok dashboard: gauges, containers, crash alert, port map')
    pg.click('.ctr:has-text("clinic-token") button[title="Stop"]'); pg.click('.modal .btn.danger')
    pg.wait_for_selector('.ctr:has-text("clinic-token") button[title="Start"]', timeout=15000)
    pg.click('.ctr:has-text("clinic-token") button[title="Start"]')
    pg.wait_for_selector('.ctr:has-text("clinic-token") button[title="Stop"]', timeout=15000)
    out.append('ok container stop/start')
    pg.click('.ctr:has-text("clinic-token") button[title="Logs"]')
    pg.wait_for_selector('.logs-out:has-text("ECONNREFUSED")', timeout=10000)
    pg.keyboard.press('Escape'); out.append('ok container logs')
    # ---- fix this error (built-in rule, no AI key)
    try: pg.click('.dash-head button:has-text("Terminal")', timeout=8000)
    except Exception: pg.screenshot(path='/tmp/shots/p1_fail.png'); print('OVERLAYS', pg.locator('.overlay').count()); raise
    pg.wait_for_function("document.querySelector('.term-wrap') && !document.querySelector('.term-wrap .term-overlay.show')", timeout=15000); time.sleep(0.7)
    pg.keyboard.type('echo "Error response from daemon: Bind for 127.0.0.1:3010 failed: port is already allocated"\n')
    pg.wait_for_selector('.fix-bar.show', timeout=5000)
    try: pg.click('.fix-chip', timeout=6000)
    except Exception: pg.screenshot(path='/tmp/shots/p1_fail.png'); print('BAR', pg.evaluate("[...document.querySelectorAll('.fix-bar')].map(b=>b.className+' '+b.getBoundingClientRect().height)")); raise
    pg.wait_for_selector('.assist >> text=Port 3010 is already used')
    pg.screenshot(path='/tmp/shots/p1_fix.png')
    pg.click('.assist-step >> nth=0 >> button:has-text("Run")'); time.sleep(1.5)
    term = pg.evaluate("[...document.querySelectorAll('.term-wrap')].map(w=>w.querySelector('.xterm-rows').innerText).join('|')")
    assert 'clinic-token' in term and 'publish=3010' in term, term[-400:]
    assert not pg.locator('.fix-bar.show').count(), 'fix bar should clear after a successful command'
    out.append('ok fix-this-error: detected, quick fix shown, step ran in terminal')
    # ---- doctor: refused port and unknown host
    pg.click('.tab.home'); add_host(pg, 'Wrong port', 'tester@127.0.0.1:1')
    pg.click('.host-card >> text=Wrong port'); pg.wait_for_selector('.term-overlay.show >> text=Diagnose', timeout=15000)
    pg.click('.term-overlay.show >> text=Diagnose'); pg.wait_for_selector('.check.fail', timeout=15000)
    assert 'nothing is listening on port 1' in pg.inner_text('.doctor')
    pg.screenshot(path='/tmp/shots/p1_doctor.png'); pg.keyboard.press('Escape')
    pg.click('.tab.home'); add_host(pg, 'Bad name', 'tester@no-such-host.invalid')
    pg.click('.host-card >> text=Bad name'); pg.wait_for_selector('.term-overlay.show >> text=Diagnose', timeout=20000)
    pg.click('.term-overlay.show >> text=Diagnose'); pg.wait_for_selector('.check.fail', timeout=15000)
    assert 'could not be found' in pg.inner_text('.doctor'); pg.keyboard.press('Escape')
    # login failure -> cancel -> doctor explains login
    pg.click('.tab.home'); add_host(pg, 'Wrong pw', 'tester@localhost:2222', 'nope')
    pg.click('.host-card >> text=Wrong pw'); pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect')
    pg.wait_for_selector('text=Log in to tester@localhost'); pg.click('.modal-foot .btn:has-text("Cancel")')
    pg.wait_for_selector('.term-overlay.show >> text=Diagnose', timeout=10000); pg.click('.term-overlay.show >> text=Diagnose')
    pg.wait_for_selector('.check.fail', timeout=15000)
    d = pg.inner_text('.doctor'); assert 'rejected the login' in d and 'password login off' in d, d
    out.append('ok connection doctor: refused port, unknown host, rejected login')
    b.close()
finally:
    listeners.kill()
print('\n'.join(out)); print('errors', errs)
