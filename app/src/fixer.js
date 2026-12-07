// "Fix this error": instant rules for common server errors, AI for everything else.
import * as ai from './ai.js';
import { h, icon, btn, iconBtn, toast, copyText } from './ui/dom.js';

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '').replace(/\r/g, '');

const ERROR_RE = /\b(error|failed|failure|denied|not found|no such file|conflict|refused|cannot|can't|unable to|fatal|exception|traceback|segmentation fault|permission|already in use|already allocated|address in use|timed out|unhealthy|exited with code [1-9]|E: )/i;
export function looksLikeError(output) {
  const t = stripAnsi(output);
  if (!ERROR_RE.test(t)) return false;
  // ignore our own grep/ss output and common false positives
  return !/^\s*$/.test(t) && !/\b0 errors?\b/i.test(t.slice(-200));
}

/** Built-in fixes: instant, no AI key needed. Returns {problem, steps[], note} or null. */
export function ruleFix(command, output) {
  const t = stripAnsi(output);
  let m;
  if ((m = t.match(/(?:Bind for|bind host port|port)\s+(?:[\d.]+:)?(\d{2,5})(?:\/tcp)?[^\n]*(?:already allocated|already in use|address already in use)/i)) || (m = t.match(/:(\d{2,5})[^\n]*address already in use/i))) {
    const port = m[1];
    return { problem: `Port ${port} is already used by another app or container, so this one can't start on it.`, steps: [
      { explain: `See which container uses port ${port}`, command: `docker ps -a --filter publish=${port} --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'` },
      { explain: `See which program listens on port ${port}`, command: `sudo ss -ltnp | grep ':${port} '` },
      { explain: 'If it is an old copy of this same app, remove it (replace NAME), then start again', command: 'docker rm -f NAME && docker compose up -d' },
    ], note: `If port ${port} belongs to a different app you use, don't stop it. Change this app's port in docker-compose.yml instead (e.g. "127.0.0.1:${Number(port) + 1}:…").` };
  }
  if ((m = t.match(/container name "\/?([\w.-]+)" is already in use/i))) {
    return { problem: `An old container named "${m[1]}" still exists, so a new one with the same name can't be created.`, steps: [
      { explain: 'Look at the old container first', command: `docker ps -a --filter name=^/${m[1]}$` },
      { explain: 'Remove the old container (data in volumes is kept) and start again', command: `docker rm -f ${m[1]} && docker compose up -d` },
    ] };
  }
  if (/permission denied[^\n]*docker\.sock/i.test(t)) {
    return { problem: 'Your user is not allowed to use Docker yet.', steps: [
      { explain: 'Add your user to the docker group', command: 'sudo usermod -aG docker $USER' },
      { explain: 'Reload groups in this session (or reconnect)', command: 'newgrp docker' },
    ] };
  }
  if ((m = t.match(/(?:^|\n)(?:bash|zsh|sh): (?:line \d+: )?([\w.-]+): (?:command )?not found/i)) || (m = t.match(/Command '([\w.-]+)' not found/i))) {
    const cmd = m[1];
    const pkg = { docker: 'docker.io', node: 'nodejs', npm: 'npm', pip: 'python3-pip', python: 'python3', 'docker-compose': 'docker-compose-plugin', rg: 'ripgrep', htop: 'htop', git: 'git', curl: 'curl' }[cmd] || cmd;
    return { problem: `"${cmd}" is not installed on this server.`, steps: [
      { explain: `Install ${pkg}`, command: `sudo apt-get update && sudo apt-get install -y ${pkg}` },
    ], note: cmd === 'docker' ? 'For the latest Docker you can also run: curl -fsSL https://get.docker.com | sudo sh' : '' };
  }
  if (/no space left on device/i.test(t)) {
    return { problem: 'The disk is full.', steps: [
      { explain: 'See how full each disk is', command: 'df -h' },
      { explain: 'Find the biggest folders', command: 'sudo du -xh / --max-depth=2 2>/dev/null | sort -rh | head -20' },
      { explain: 'Remove unused Docker images and build cache (running containers are not touched)', command: 'docker image prune -a -f && docker builder prune -f' },
    ] };
  }
  if (/Could not get lock \/var\/lib\/(dpkg|apt)/i.test(t)) {
    return { problem: 'Another install/update is running (often automatic updates).', steps: [
      { explain: 'See what is using apt', command: 'ps aux | grep -E "apt|dpkg" | grep -v grep' },
    ], note: 'Usually it is best to wait a few minutes and try again.' };
  }
  if (/fatal: not a git repository/i.test(t)) {
    return { problem: 'This folder is not a git repository.', steps: [{ explain: 'Check where you are', command: 'pwd && ls' }] };
  }
  if (/nginx: \[emerg\]/i.test(t)) {
    return { problem: 'The Nginx configuration has an error.', steps: [{ explain: 'Show the exact error and file', command: 'sudo nginx -t' }] };
  }
  return null;
}

/** Docked panel inside a terminal that shows the fix and lets the user run each step. */
export class FixPanel {
  constructor(session) {
    this.session = session;
    this.el = h('div.assist');
    this.el.style.display = 'none';
  }
  hide() { this.el.style.display = 'none'; }
  show(children) { this.el.replaceChildren(...children); this.el.style.display = ''; }

  async open(err, { forceAi = false } = {}) {
    const head = (title) => h('div.assist-head', icon('sparkle', 16), h('b', title), h('div.spacer'), iconBtn('x', 'Close', () => this.hide()));
    const rule = forceAi ? null : ruleFix(err.command, err.output);
    if (rule) return this.render(rule, head, err, true);
    if (!ai.aiReady()) {
      return this.show([head('Fix this error'), h('p.muted', 'This one needs the AI assistant. Add your AI key in Settings → AI assistant (Anthropic or OpenAI-compatible), then try again.')]);
    }
    this.show([head('Fix this error'), h('div.row', h('div.spinner.small'), h('span.muted', 'Reading the error…'))]);
    try {
      const fix = await ai.fixError({ command: err.command, output: stripAnsi(err.output), host: this.session.host?.address });
      this.render(fix, head, err, false);
    } catch (e) {
      this.show([head('Fix this error'), h('p.muted', `AI couldn't answer: ${e.message}`)]);
    }
  }

  render(fix, head, err, fromRule) {
    const steps = (fix.steps || []).filter((s) => s && s.command);
    this.show([
      head(fromRule ? 'Quick fix' : 'AI fix'),
      h('p.assist-problem', fix.problem || ''),
      h('div.assist-steps', steps.map((s, i) => h('div.assist-step',
        h('div.assist-num', String(i + 1)),
        h('div.assist-body', h('div.muted.small', s.explain || ''), h('code', s.command)),
        h('div.assist-actions',
          iconBtn('copy', 'Copy', () => copyText(s.command)),
          btn('Insert', () => { this.session.userInput(s.command); this.session.focus(); }, '', null),
          btn('Run', () => { this.session.runCommand(s.command); }, 'primary', 'play'))))),
      fix.note ? h('div.assist-note', icon('bolt', 14), h('span', fix.note)) : null,
      fromRule ? h('button.link', { onclick: () => this.open(err, { forceAi: true }) }, ai.aiReady() ? 'Not it? Ask AI instead' : '') : null,
    ]);
  }
}

export { stripAnsi };
