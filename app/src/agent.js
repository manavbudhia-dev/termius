// AI agent: give it a goal; it proposes one command at a time, you approve each one, it reads the result and continues.
import { native } from './transport.js';
import { hostTitle } from './vault.js';
import { openHostConn, errText } from './connect.js';
import { h, icon, btn, toast, modal, promptDlg } from './ui/dom.js';
import { checkDanger } from './danger.js';
import * as ai from './ai.js';

const MAX_STEPS = 12;
const READ_ONLY = /^(sudo\s+(-n\s+)?)?(ls|cat|head|tail|grep|egrep|find|df|du|free|uptime|uname|hostname|whoami|id|ps|top -bn1|ss|netstat|ip\s+a|ip\s+addr|ping -c|curl\s+-s?I|curl -fsS|wc|stat|which|journalctl|systemctl\s+(status|is-active|list-units)|docker\s+(ps|logs|inspect|stats --no-stream|images|compose\s+(ps|ls|logs|config))|nginx -t|git\s+(status|log|remote -v|branch)|env|printenv|date|lsblk|mount|cat \/etc\/os-release)\b/;
const isSafeReadOnly = (cmd) => READ_ONLY.test(cmd.trim()) && !/[>|;&`$]\s*\S/.test(cmd.replace(/\|\s*(head|tail|grep|wc|sort|uniq|awk|cut)\b[^|;&]*/g, '').replace(/2>&1/g, ''));

export class AgentSession {
  constructor(host, app, { goal = '' } = {}) {
    this.host = host; this.app = app; this.id = 'a' + Math.random().toString(36).slice(2, 9);
    this.title = `Agent · ${hostTitle(host)}`; this.state = 'idle'; this.listeners = { status: new Set() };
    this.history = []; this.running = false;
    this.goalInput = h('textarea.input', { rows: 2, placeholder: 'What should I do? e.g. "Find out why clinic-token is not working and fix it"' }, goal);
    this.goalInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.begin(); } });
    this.autoSafe = h('input', { type: 'checkbox' });
    this.stepsEl = h('div.agent-steps');
    const examples = ['Why is my app not working? Check containers and logs', 'Free up disk space safely', 'Is n8n healthy? Check status and recent errors', 'Which apps use which ports?', 'Check for pending security updates'];
    this.startBtn = btn('Start', () => this.begin(), 'primary', 'play');
    const mic = native.voice ? btn('Speak', async () => { try { const t = await native.voice({ prompt: 'What should the agent do?' }); if (t) this.goalInput.value = t; } catch (e) { if (e.code !== 'CANCELLED') toast(e.message, 'error'); } }, '', 'mic') : null;
    this.el = h('div.dash-wrap.agent',
      h('div.dash-head', h('h2', icon('robot', 20), ' AI agent'), h('span.muted.small', hostTitle(host))),
      h('div.agent-intro', h('p.muted', 'Tell the agent what you want. It suggests one command at a time and waits for your OK before running anything.'),
        this.goalInput,
        h('div.row.wrap.agent-examples', examples.map((x) => h('button.tag', { onclick: () => { this.goalInput.value = x; this.goalInput.focus(); } }, x))),
        h('div.row', this.startBtn, mic, h('label.field.check.inline', this.autoSafe, h('span', 'Auto-run read-only checks (ls, logs, status…)')))),
      this.stepsEl);
  }
  on(evt, fn) { this.listeners[evt]?.add(fn); return () => this.listeners[evt]?.delete(fn); }
  mount(parent) { if (this.el.parentNode !== parent) parent.appendChild(this.el); }
  focus() { if (!this.running) this.goalInput.focus(); }
  refit() {}
  async start() {
    if (!ai.aiReady()) this.stepsEl.replaceChildren(h('div.dash-alert.warn', icon('bolt', 16), h('span', 'The agent needs an AI key. Add it in Settings → AI assistant (Anthropic, or any OpenAI-compatible service).')));
  }

  async ensureConn() {
    if (this.connId) return;
    const { connId } = await openHostConn(this.host);
    this.connId = connId;
  }

  async begin() {
    const goal = this.goalInput.value.trim();
    if (!goal) return this.goalInput.focus();
    if (!ai.aiReady()) return toast('Add your AI key in Settings → AI assistant', 'error');
    this.goal = goal; this.history = []; this.running = true; this.stopped = false;
    this.startBtn.disabled = true;
    this.stepsEl.replaceChildren(h('div.agent-goal', icon('robot', 16), h('b', 'Goal: '), h('span', goal)));
    try { await this.ensureConn(); } catch (e) { return this.finish(`Could not connect: ${errText(e)}`, true); }
    this.next();
  }

  async next() {
    if (this.stopped) return;
    if (this.history.length >= MAX_STEPS) return this.finish(`Stopped after ${MAX_STEPS} steps. Start again with a narrower goal if something is left.`);
    const thinking = h('div.agent-step.thinking', h('div.spinner.small'), h('span.muted', 'Thinking…'));
    this.stepsEl.append(thinking); this.scroll();
    let r;
    try { r = await ai.agentStep({ goal: this.goal, history: this.history, host: `${this.host.address} (${hostTitle(this.host)})` }); }
    catch (e) { thinking.remove(); return this.finish(`AI error: ${e.message}`, true); }
    thinking.remove();
    if (this.stopped) return;
    if (r.done || !r.command) return this.finish(r.summary || 'Done.');
    this.propose(r);
  }

  propose(r) {
    let command = r.command.trim();
    const danger = checkDanger(command);
    const risky = !!(r.risky || danger);
    const cmdEl = h('code.agent-cmd', command);
    const out = h('pre.logs-out.short'); out.style.display = 'none';
    const status = h('span.pill', 'Waiting for you');
    const actions = h('div.row.wrap');
    const card = h('div.agent-step' + (risky ? '.risky' : ''),
      h('div.agent-step-head', h('b', `Step ${this.history.length + 1}`), status),
      r.thought ? h('div.agent-thought', r.thought) : null,
      cmdEl,
      danger ? h('div.assist-note', icon('bolt', 14), h('span', `${danger.title}: ${danger.why}`)) : r.risky ? h('div.assist-note', icon('bolt', 14), h('span', 'This step changes something on the server.')) : null,
      actions, out);
    const run = async () => {
      if (risky && !(await modal('Run this step?', h('div', h('code.danger-cmd', command), h('p', danger ? danger.why : 'This step changes something on the server.')), [{ label: 'Cancel', value: false, cls: 'primary' }, { label: 'Run it', value: true, cls: 'danger' }]))) return;
      actions.replaceChildren(); status.textContent = 'Running…'; status.className = 'pill';
      let res;
      try { res = await native.call('exec', this.connId, command, { timeout: 120000 }); }
      catch (e) { res = { code: -1, stdout: '', stderr: errText(e) }; if (/closed/i.test(e.message)) { this.connId = null; await this.ensureConn().catch(() => {}); } }
      const text = ((res.stdout || '') + (res.stderr ? '\n' + res.stderr : '')).trim();
      out.textContent = text || '(no output)'; out.style.display = '';
      status.textContent = res.code === 0 ? 'Done' : `Exit ${res.code}`; status.className = 'pill ' + (res.code === 0 ? 'ok' : 'warn');
      this.history.push({ command, code: res.code, output: text.slice(-4000) });
      this.next();
    };
    const skip = () => { actions.replaceChildren(); status.textContent = 'Skipped'; this.history.push({ command, code: 'skipped', output: 'The user chose not to run this command. Suggest a different approach or finish.' }); this.next(); };
    const edit = async () => { const v = await promptDlg('Edit command', 'Command', command); if (v && v.trim()) { command = v.trim(); cmdEl.textContent = command; } };
    actions.append(btn('Run', run, risky ? 'danger' : 'primary', 'play'), btn('Edit', edit, '', 'edit'), btn('Skip', skip), btn('Stop', () => this.finish('Stopped by you.'), ''));
    this.stepsEl.append(card); this.scroll();
    if (!risky && this.autoSafe.checked && isSafeReadOnly(command)) run();
  }

  finish(summary, isError) {
    this.running = false; this.stopped = true; this.startBtn.disabled = false;
    this.stepsEl.querySelectorAll('.agent-step .row.wrap').forEach((a) => a.replaceChildren());
    this.stepsEl.append(h('div.agent-summary' + (isError ? '.bad' : ''), h('div.agent-step-head', icon(isError ? 'x' : 'check', 16), h('b', isError ? 'Stopped' : 'Summary')), h('div', summary),
      h('div.row', btn('New goal', () => { this.goalInput.value = ''; this.goalInput.focus(); this.el.scrollTop = 0; }, '', 'plus'))));
    this.scroll();
  }
  scroll() { requestAnimationFrame(() => { this.el.scrollTop = this.el.scrollHeight; }); }

  async dispose() {
    this.stopped = true;
    if (this.connId) await native.call('closeConn', this.connId).catch(() => {});
    this.el.remove();
  }
}

export { isSafeReadOnly };
