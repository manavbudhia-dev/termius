# Phase 3: phone alerts (ntfy mock on :9912), widget status on sync server, backups, AI session summary (mock AI :9911).
import time, subprocess, json, glob
from playwright.sync_api import sync_playwright
URL = 'http://127.0.0.1:5173/'
subprocess.run("sudo crontab -u tester -r 2>/dev/null; sudo rm -rf /home/tester/.zealterm /home/tester/zealterm-backups /home/tester/zealterm-restore /tmp/fakedocker.state /tmp/ntfy.log", shell=True)
mock = subprocess.Popen(['python3', 'test/mock_ai.py'])
ntfy = subprocess.Popen(['python3', '/tmp/ntfy_mock.py']); time.sleep(0.6)
errs = []; out = []
def wait_term(pg): pg.wait_for_function("[...document.querySelectorAll('.term-wrap')].some(w=>w.offsetParent && !w.querySelector('.term-overlay.show'))", timeout=15000); time.sleep(0.7)
def term_text(pg): return pg.evaluate("[...document.querySelectorAll('.term-wrap')].filter(w=>w.offsetParent).map(w=>w.querySelector('.xterm-rows').innerText).join('|')")
try:
  with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 1360, 'height': 950}, bypass_csp=True); pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(URL); pg.fill('input[placeholder="Master password"]', 'phase3pass'); pg.fill('input[placeholder="Repeat password"]', 'phase3pass'); pg.click('text=Create vault')
    pg.wait_for_selector('.welcome-card')
    # mock AI
    pg.click('.nav:has-text("Settings")'); sec = pg.locator('section:has-text("AI assistant")')
    sec.locator('select').first.select_option('openai'); sec.locator('input[type=password]').fill('k'); sec.locator('input[placeholder^="claude"]').fill('mock')
    sec.locator('label.field:has-text("Base URL") input').fill('http://127.0.0.1:9911/v1'); pg.click('.view-head .btn.primary'); time.sleep(0.3)
    # sync account (needed for the widget status)
    pg.click('.nav:has-text("Sync & Teams")'); f = pg.locator('.view section').first
    f.locator('input').nth(0).fill('http://127.0.0.1:8787'); f.locator('input').nth(1).fill(f'p3{int(time.time())}@x.io'); f.locator('input').nth(2).fill('accountpass1')
    pg.click('button:has-text("Create account")'); pg.wait_for_selector('.sync-ok', timeout=30000)
    # server
    pg.click('.nav:has-text("Servers")'); pg.click('text=Add a server step by step')
    m = pg.locator('.modal'); m.locator('input[placeholder^="e.g. 152"]').fill('tester@127.0.0.1:2222'); m.locator('input[placeholder="e.g. My Oracle server (optional)"]').fill('Lab')
    m.locator('input[type=password]').first.fill('testpass'); pg.click('.modal-foot .btn:nth-child(2)'); time.sleep(0.3)
    pg.click('.host-card button[title="Dashboard"]'); pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect')
    pg.wait_for_selector('.auto-card:has-text("Phone alerts")', timeout=20000)
    # ---- alerts
    pg.click('.auto-card .btn:has-text("Set up phone alerts")'); mm = pg.locator('.modal')
    mm.locator('input.mono').first.fill('http://127.0.0.1:9912/zt-ui')
    assert mm.locator('label.field.check:has-text("home-screen widget") input').is_checked()
    pg.screenshot(path='/tmp/shots/p3_alerts_setup.png')
    pg.click('.modal .btn.primary:has-text("Turn on alerts")')
    pg.wait_for_selector('.auto-card:has-text("Phone alerts") .pill.ok', timeout=30000)
    time.sleep(1)
    log = open('/tmp/ntfy.log').read()
    assert 'ZealTerm test' in log and 'old-worker is down' in log, log
    db = json.load(open('/tmp/ztdata11/db.json'))
    st = list(db.get('status', {}).values())
    assert st and st[0]['data']['name'] == 'Lab' and st[0]['data']['ok'] is False, st
    assert subprocess.run("sudo crontab -u tester -l | grep -q zealterm-monitor", shell=True).returncode == 0
    out.append('ok phone alerts: installed via dashboard, test + problem notifications sent, cron set, widget status on sync server')
    # ---- backups
    pg.click('.auto-card .btn:has-text("Set up backups")')
    paths = pg.input_value('.modal textarea')
    assert '~/time-token' in paths and '~/n8n' in paths, paths
    pg.click('.modal .btn.primary:has-text("Turn on backups")')
    pg.wait_for_selector('.modal >> text=Run the first backup now?'); pg.click('.modal .btn.primary')
    wait_term(pg); time.sleep(3)
    assert 'BACKUP_DONE' in term_text(pg), term_text(pg)[-400:]
    pg.locator('.tab').nth(1).click(); time.sleep(0.3); pg.click('.dash-head .btn:has-text("Refresh")')
    pg.wait_for_selector('.backup-row', timeout=15000)
    pg.screenshot(path='/tmp/shots/p3_dashboard.png', full_page=True)
    pg.click('.backup-row >> nth=0 >> button[title="Restore a copy"]'); pg.click('.modal .btn.primary:has-text("Unpack copy")')
    wait_term(pg); time.sleep(2)
    assert subprocess.run("sudo ls /home/tester/zealterm-restore/*/time-token/app.txt", shell=True, capture_output=True).returncode == 0
    out.append('ok backups: suggested folders, scheduled, first backup, listed, restore copy unpacked (live files untouched)')
    # ---- AI session summary
    pg.click('.tab.home'); pg.click('.nav:has-text("Session logs")'); time.sleep(1.5)
    pg.click('.view-head .btn:has-text("Ask AI about my sessions")'); pg.click('.modal .btn.primary:has-text("Ask")')
    pg.wait_for_selector('.ai-out:has-text("Deployed clinic-token")', timeout=20000)
    out.append('ok AI session summary across recorded sessions')
    b.close()
finally:
    mock.kill(); ntfy.kill()
print('\n'.join(out)); print('errors', errs)
