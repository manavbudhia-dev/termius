# Phase 2: risky-command warning, smart saved commands, one-tap deploy, AI agent (mock AI on :9911).
import time, subprocess
from playwright.sync_api import sync_playwright
URL = 'http://127.0.0.1:5173/'
mock = subprocess.Popen(['python3', 'test/mock_ai.py']); time.sleep(0.5)
subprocess.run('rm -f /tmp/fakedocker.state', shell=True)
errs = []; out = []
def term_text(pg): return pg.evaluate("[...document.querySelectorAll('.term-wrap')].filter(w=>w.offsetParent).map(w=>w.querySelector('.xterm-rows').innerText).join('|')")
def wait_term(pg): pg.wait_for_function("[...document.querySelectorAll('.term-wrap')].some(w=>w.offsetParent && !w.querySelector('.term-overlay.show'))", timeout=15000); time.sleep(0.7)
try:
  with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 1360, 'height': 900}, bypass_csp=True); pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(URL); pg.fill('input[placeholder="Master password"]', 'phase2pass'); pg.fill('input[placeholder="Repeat password"]', 'phase2pass'); pg.click('text=Create vault')
    pg.wait_for_selector('.welcome-card')
    # AI settings -> mock
    pg.click('.nav:has-text("Settings")'); sec = pg.locator('section:has-text("AI assistant")')
    sec.locator('select').first.select_option('openai'); sec.locator('input[type=password]').fill('test-key')
    sec.locator('input[placeholder^="claude"]').fill('mock'); time.sleep(0.2)
    sec.locator('label.field:has-text("Base URL") input').fill('http://127.0.0.1:9911/v1')
    pg.click('.view-head .btn.primary'); time.sleep(0.3)
    pg.click('.nav:has-text("Servers")'); pg.click('text=Add a server step by step')
    m = pg.locator('.modal'); m.locator('input[placeholder^="e.g. 152"]').fill('tester@127.0.0.1:2222'); m.locator('input[placeholder="e.g. My Oracle server (optional)"]').fill('Lab')
    m.locator('input[type=password]').first.fill('testpass'); pg.click('.modal .btn.primary:has-text("Save & connect")')
    pg.wait_for_selector('text=Trust & connect'); pg.click('text=Trust & connect'); wait_term(pg)
    # ---- risky command: cancel keeps it from running
    pg.keyboard.type('rm -rf ~/'); pg.keyboard.press('Enter')
    pg.wait_for_selector('.modal >> text=Deletes a whole system or home folder')
    pg.screenshot(path='/tmp/shots/p2_danger.png')
    pg.click('.modal-foot .btn:has-text("Cancel")'); time.sleep(0.6)
    assert subprocess.run('sudo test -d /home/tester/n8n', shell=True).returncode == 0
    pg.keyboard.press('Control+u'); pg.keyboard.type('docker system prune'); pg.keyboard.press('Enter')
    pg.wait_for_selector('.modal >> text=Are you sure?'); pg.click('.modal-foot .btn:has-text("Run anyway")'); time.sleep(1)
    assert 'fake docker: system prune' in term_text(pg)
    out.append('ok risky commands: blocked until confirmed, cancel keeps it from running')
    # ---- smart save after 3 runs
    for i in range(3): pg.keyboard.type('echo smart-command-123\n'); time.sleep(0.5)
    pg.wait_for_selector('.save-bar.show'); pg.click('.save-bar .btn:has-text("Save it")')
    pg.fill('.modal input', 'Smart one'); pg.click('.modal .btn.primary'); time.sleep(0.3)
    pg.click('.ws-tools button[title="Snippets"]'); menu = pg.evaluate("document.querySelector('.popmenu').textContent")
    assert 'Often used here' in menu and 'echo smart-command-123' in menu and 'Smart one' in menu, menu
    assert 'docker system prune' not in menu, 'risky command offered as favourite'
    pg.keyboard.press('Escape'); pg.mouse.click(700, 500)
    out.append('ok smart saved commands: offered after 3 runs, saved, shown as favourite')
    # ---- one-tap deploy
    pg.click('.ws-tools button[title="Server dashboard"]'); pg.wait_for_selector('.dash-sec:has-text("Projects")', timeout=20000)
    pg.click('.ctr:has-text("time-token") .btn:has-text("Deploy")'); pg.wait_for_selector('.modal >> text=Deploy time-token')
    pg.click('.modal-foot .btn:has-text("Deploy")'); wait_term(pg); time.sleep(2)
    t = term_text(pg); assert 'fake compose: compose up -d --build' in t, t[-500:]
    out.append('ok one-tap deploy runs git pull + compose up in a terminal tab')
    # ---- AI agent (mock)
    pg.click('.ws-tools button[title="AI agent: give it a task"]')
    pg.fill('.agent textarea', 'Clean up crashed containers'); pg.click('.agent .btn:has-text("Start")')
    pg.wait_for_selector('.agent-step:has-text("docker ps -a") >> text=Run', timeout=15000)
    pg.click('.agent-step:has-text("docker ps -a") .btn:has-text("Run")')
    pg.wait_for_selector('.agent-step.risky:has-text("docker rm -f old-worker")', timeout=15000)
    assert 'n8n' in pg.inner_text('.agent-step:has-text("docker ps -a") pre')
    pg.click('.agent-step.risky .btn:has-text("Run")'); pg.wait_for_selector('.modal >> text=Run this step?'); pg.click('.modal-foot .btn:has-text("Run it")')
    pg.wait_for_selector('.agent-summary:has-text("Removed the crashed")', timeout=15000)
    pg.screenshot(path='/tmp/shots/p2_agent.png', full_page=True)
    out.append('ok AI agent: proposes, waits for approval, extra confirm for risky step, summary')
    # ---- fix with AI path (mock): error with no built-in rule
    pg.click('.tab:has-text("Lab") >> nth=0')
    b.close()
finally:
    mock.kill()
print('\n'.join(out)); print('errors', errs)
