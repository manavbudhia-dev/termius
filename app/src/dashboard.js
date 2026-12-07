// Server dashboard: health, Docker containers with one-tap actions, and a map of which app uses which port.
import { native } from './transport.js';
import { hostTitle, get, put } from './vault.js';
import { openHostConn, errText } from './connect.js';
import { h, icon, btn, iconBtn, toast, modal, confirmDlg, promptDlg, fmtBytes } from './ui/dom.js';
import { showDoctor } from './doctor.js';
import { FixPanel } from './fixer.js';
import * as ai from './ai.js';

const SAFE_NAME = /^[A-Za-z0-9_.-]+$/;
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// One round-trip collects everything. Sections are separated by @@MARKERS.
const PROBE = `
D=docker; $D info >/dev/null 2>&1 || { sudo -n docker info >/dev/null 2>&1 && D="sudo -n docker"; }
echo @@DCMD; echo "$D"
echo @@HOST; hostname; (. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME"); uptime -p 2>/dev/null || uptime; nproc
echo @@LOAD; cat /proc/loadavg
echo @@CPU; head -1 /proc/stat
echo @@MEM; free -b | awk 'NR==2{print $2, $3, $7} NR==3{print "swap", $2, $3}'
echo @@DISK; df -B1 -P -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null | awk 'NR>1{print $2, $3, $4, $6}'
echo @@DOCKER; if command -v docker >/dev/null 2>&1; then $D ps -a --format '{{json .}}' 2>&1 | head -300; else echo NO_DOCKER; fi
echo @@DSTATS; $D stats --no-stream --format '{{json .}}' 2>/dev/null | head -300
echo @@COMPOSE; $D compose ls -a --format json 2>/dev/null
echo @@PORTS; (sudo -n ss -ltnpH 2>/dev/null || ss -ltnpH 2>/dev/null || ss -ltnH 2>/dev/null)
echo @@TOP; ps -eo pid,comm,%cpu,%mem --sort=-%cpu --no-headers 2>/dev/null | head -8
echo @@END`;

function sections(out) {
  const res = {}; let cur = null;
  for (const line of out.split('\n')) {
    const m = line.match(/^@@([A-Z]+)$/);
    if (m) { cur = m[1]; res[cur] = []; continue; }
    if (cur) res[cur].push(line);
  }
  return res;
}
const jsonLines = (lines) => (lines || []).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

export function parseProbe(out, prevCpu) {
  const s = sections(out);
  const [hostname, osName, uptime, cores] = s.HOST || [];
  const load = (s.LOAD?.[0] || '').split(' ').slice(0, 3).map(Number);
  const cpuNums = (s.CPU?.[0] || '').trim().split(/\s+/).slice(1).map(Number);
  const idle = (cpuNums[3] || 0) + (cpuNums[4] || 0), total = cpuNums.reduce((a, b) => a + b, 0);
  let cpuPct = null;
  if (prevCpu && total > prevCpu.total) cpuPct = Math.max(0, Math.min(100, 100 * (1 - (idle - prevCpu.idle) / (total - prevCpu.total))));
  const memL = (s.MEM?.[0] || '').split(' ').map(Number);
  const swapL = (s.MEM?.[1] || '').split(' ');
  const disks = (s.DISK || []).filter(Boolean).map((l) => { const [size, used, avail, mount] = l.split(/\s+/); return { size: +size, used: +used, avail: +avail, mount }; }).filter((d) => d.size > 0);
  const dockerRaw = s.DOCKER || [];
  const noDocker = dockerRaw[0] === 'NO_DOCKER';
  const dockerDenied = dockerRaw.some((l) => /permission denied/i.test(l));
  const containers = jsonLines(dockerRaw).map((c) => ({ id: c.ID, name: c.Names, image: c.Image, state: c.State || (/^Up/.test(c.Status) ? 'running' : 'exited'), status: c.Status, ports: c.Ports || '', project: (c.Labels || '').match(/com\.docker\.compose\.project=([^,]+)/)?.[1] || '' }));
  const stats = Object.fromEntries(jsonLines(s.DSTATS).map((x) => [x.Name, { cpu: x.CPUPerc, mem: x.MemUsage, memPct: x.MemPerc }]));
  let compose = []; try { compose = JSON.parse((s.COMPOSE || []).join('') || '[]'); } catch {}
  const ports = parsePorts(s.PORTS || [], containers);
  const top = (s.TOP || []).filter(Boolean).map((l) => { const [pid, comm, cpu, mem] = l.trim().split(/\s+/); return { pid, comm, cpu: +cpu, mem: +mem }; });
  return {
    dockerCmd: (s.DCMD?.[0] || 'docker').trim() || 'docker',
    hostname, osName, uptime, cores: +cores || 1, load, cpuPct, cpuSample: { idle, total },
    mem: { total: memL[0], used: memL[1], avail: memL[2] }, swap: swapL[0] === 'swap' ? { total: +swapL[1], used: +swapL[2] } : null,
    disks, noDocker, dockerDenied, containers, stats, compose, ports, top,
  };
}

/** Listening ports joined with the container or program that owns them. */
export function parsePorts(lines, containers) {
  const byHostPort = {};
  for (const c of containers) {
    for (const m of (c.ports || '').matchAll(/(?:([\d.:[\]]+):)?(\d+)->(\d+)\/(tcp|udp)/g)) byHostPort[m[2]] = { container: c.name, inner: m[3] };
  }
  const seen = new Map();
  for (const l of lines) {
    const parts = l.trim().split(/\s+/); if (parts.length < 4) continue;
    const local = parts[3];
    const m = local.match(/^(.*):(\d+)$/); if (!m) continue;
    const addr = m[1].replace(/^\[|\]$/g, ''), port = m[2];
    const proc = (l.match(/users:\(\("([^"]+)"/) || [])[1] || '';
    const pub = addr === '0.0.0.0' || addr === '*' || addr === '::' || addr === '[::]';
    const key = port;
    const prev = seen.get(key);
    const owner = byHostPort[port]?.container ? `${byHostPort[port].container}` : (proc === 'docker-proxy' ? 'docker' : proc);
    const row = { port: +port, addr, public: pub || prev?.public, owner: owner || prev?.owner || '?', container: byHostPort[port]?.container || prev?.container, proc };
    seen.set(key, row);
  }
  return [...seen.values()].sort((a, b) => a.port - b.port);
}

const pctColor = (p) => p >= 90 ? 'bad' : p >= 75 ? 'warn' : 'good';
const KNOWN_PORTS = { 22: 'SSH', 80: 'Web (HTTP)', 443: 'Web (HTTPS)', 5678: 'n8n', 3306: 'MySQL', 5432: 'PostgreSQL', 6379: 'Redis', 27017: 'MongoDB', 53: 'DNS', 25: 'Mail', 2019: 'Caddy admin' };

export class DashboardSession {
  constructor(host, app) {
    this.host = host; this.app = app; this.id = 'd' + Math.random().toString(36).slice(2, 9);
    this.title = `${hostTitle(host)}`; this.state = 'idle'; this.listeners = { status: new Set() };
    this.body = h('div.dash-body');
    this.updated = h('span.muted.small', '');
    this.el = h('div.dash-wrap', h('div.dash-head', h('h2', icon('gauge', 20), ' ', hostTitle(host)), this.updated, h('div.spacer'),
      btn('Refresh', () => this.refresh(true), '', 'refresh'), btn('Terminal', () => app.openTerminal(host), '', 'terminal')), this.body);
    this.body.append(h('div.dash-loading', h('div.spinner'), h('div.muted', 'Connecting…')));
  }
  on(evt, fn) { this.listeners[evt]?.add(fn); return () => this.listeners[evt]?.delete(fn); }
  mount(parent) { if (this.el.parentNode !== parent) parent.appendChild(this.el); }
  focus() {}
  refit() {}

  async start() {
    try {
      const { connId } = await openHostConn(this.host, { onStatus: () => {} });
      if (this.disposed) { native.call('closeConn', connId).catch(() => {}); return; }
      this.connId = connId; this.state = 'connected';
      await this.refresh(true);
      this.timer = setInterval(() => { if (this.el.isConnected && !document.hidden) this.refresh(); }, 6000);
    } catch (e) {
      this.state = 'error';
      this.body.replaceChildren(h('div.dash-loading', h('div.ov-title', 'Could not connect'), h('div.muted', errText(e)),
        h('div.row', btn('Try again', () => { this.body.replaceChildren(h('div.dash-loading', h('div.spinner'))); this.start(); }, 'primary', 'refresh'),
          btn('Diagnose', () => showDoctor(this.host, e, { onRetry: () => this.start() }), '', 'search'))));
    }
  }

  async exec(cmd) { return native.call('exec', this.connId, cmd); }

  async refresh(force) {
    if (!this.connId || (this.busy && !force)) return;
    this.busy = true;
    try {
      const r = await this.exec(PROBE);
      const d = parseProbe(r.stdout, this.prevCpu);
      this.prevCpu = d.cpuSample;
      this.data = d; this.dockerPrefix = d.dockerCmd;
      this.render();
      this.updated.textContent = `Updated ${new Date().toLocaleTimeString()}`;
    } catch (e) {
      if (/closed/i.test(e.message)) { clearInterval(this.timer); this.connId = null; this.body.prepend(h('div.dash-alert.bad', 'Connection lost. ', h('a', { onclick: () => this.start() }, 'Reconnect'))); }
    } finally { this.busy = false; }
  }

  dockerCmd() { return this.dockerPrefix || 'docker'; }

  render() {
    const d = this.data;
    const memPct = d.mem.total ? (100 * (d.mem.total - d.mem.avail)) / d.mem.total : 0;
    const root = d.disks.find((x) => x.mount === '/') || d.disks[0];
    const diskPct = root ? (100 * root.used) / root.size : 0;
    const loadPct = (100 * d.load[0]) / d.cores;
    const gauge = (label, pct, sub) => h('div.gauge.' + pctColor(pct ?? 0),
      h('div.gauge-top', h('span', label), h('b', pct == null ? '…' : `${Math.round(pct)}%`)),
      h('div.bar', h('i', { style: { width: `${Math.min(100, pct || 0)}%` } })), h('div.muted.small', sub));
    const running = d.containers.filter((c) => c.state === 'running').length;
    const stopped = d.containers.length - running;
    const issues = [];
    if (diskPct >= 90) issues.push(`Disk is ${Math.round(diskPct)}% full.`);
    if (memPct >= 90) issues.push(`Memory is ${Math.round(memPct)}% used.`);
    for (const c of d.containers) if (c.state !== 'running' && /Exited \((?!0\))/.test(c.status)) issues.push(`Container "${c.name}" crashed (${c.status}).`);
    for (const c of d.containers) if (/unhealthy/.test(c.status)) issues.push(`Container "${c.name}" is unhealthy.`);

    this.body.replaceChildren(
      issues.length ? h('div.dash-alert.warn', icon('bolt', 16), h('div', issues.map((i) => h('div', i)))) : h('div.dash-alert.good', icon('check', 16), h('span', 'Everything looks healthy.')),
      h('div.gauges',
        gauge('CPU', d.cpuPct ?? Math.min(100, loadPct), `${d.cores} cores · load ${d.load.map((x) => x.toFixed(2)).join(' ')}`),
        gauge('Memory', memPct, `${fmtBytes(d.mem.total - d.mem.avail)} of ${fmtBytes(d.mem.total)}`),
        gauge('Disk /', diskPct, root ? `${fmtBytes(root.avail)} free of ${fmtBytes(root.size)}` : ''),
        h('div.gauge.info', h('div.gauge-top', h('span', 'Server')), h('b.server-name', d.hostname || ''), h('div.muted.small', `${d.osName || ''} · ${d.uptime || ''}`))),
      this.renderProjects(d),
      this.renderContainers(d, running, stopped),
      this.renderPorts(d),
      h('details.dash-sec', h('summary', 'Top processes'), h('div.table.compact', d.top.map((p) => h('div.trow.proc', h('code', p.comm), h('span.muted', `pid ${p.pid}`), h('span', `${p.cpu}% CPU`), h('span', `${p.mem}% RAM`))))),
    );
  }

  renderContainers(d, running, stopped) {
    const head = h('div.dash-sec-head', h('h3', icon('server', 16), ` Apps (Docker) `, h('span.pill', `${running} running`), stopped ? h('span.pill.dim', `${stopped} stopped`) : null));
    if (d.noDocker) return h('section.dash-sec', head, h('p.muted', 'Docker is not installed on this server.'));
    if (d.dockerDenied) return h('section.dash-sec', head, h('div.dash-alert.warn', 'Your user can\'t use Docker yet. Run this once in a terminal, then reconnect: ', h('code', 'sudo usermod -aG docker $USER')));
    if (!d.containers.length) return h('section.dash-sec', head, h('p.muted', 'No containers yet.'));
    const rows = [...d.containers].sort((a, b) => (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1) || a.name.localeCompare(b.name)).map((c) => {
      const st = d.stats[c.name];
      const up = c.state === 'running';
      const health = /unhealthy/.test(c.status) ? 'bad' : up ? 'good' : /Exited \(0\)/.test(c.status) ? 'dim' : 'bad';
      return h('div.ctr',
        h('span.dot.' + health),
        h('div.ctr-main', h('b', c.name), h('div.muted.small', `${c.status}${c.project ? ' · ' + c.project : ''}`), c.ports ? h('div.small.mono.ctr-ports', c.ports.replace(/, \[::\]:\d+->\d+\/tcp/g, '')) : null),
        st ? h('div.ctr-stats.small', h('span', st.cpu), h('span.muted', st.mem.split(' / ')[0])) : h('div.ctr-stats'),
        h('div.ctr-actions',
          up ? iconBtn('refresh', 'Restart', () => this.containerAction('restart', c)) : iconBtn('play', 'Start', () => this.containerAction('start', c)),
          up ? iconBtn('stop', 'Stop', () => this.containerAction('stop', c)) : null,
          iconBtn('log', 'Logs', () => this.showLogs(c)),
          up ? iconBtn('terminal', 'Open shell inside', () => this.shell(c)) : null));
    });
    return h('section.dash-sec', head, h('div.ctr-list', rows));
  }

  // ---------- one-tap deploy ----------
  projectDir(p) { const f = (p.ConfigFiles || '').split(',')[0]; return f ? f.replace(/\/[^/]+$/, '') : ''; }
  deployCommand(p) {
    const saved = get('hosts', this.host.id)?.deploy?.[p.Name];
    if (saved) return saved;
    const dir = this.projectDir(p), D = this.dockerCmd();
    return `cd ${q(dir)} && { [ -d .git ] && git pull --ff-only || true; } && ${D} compose up -d --build`;
  }
  renderProjects(d) {
    if (!d.compose?.length) return null;
    return h('section.dash-sec', h('div.dash-sec-head', h('h3', icon('rocket', 16), ' Projects'), h('span.muted.small', 'Deploy = get the latest code from Git and rebuild')),
      h('div.ctr-list', d.compose.map((p) => {
        const up = /running/.test(p.Status || '');
        return h('div.ctr',
          h('span.dot.' + (up ? 'good' : 'bad')),
          h('div.ctr-main', h('b', p.Name), h('div.muted.small.mono', this.projectDir(p))),
          h('div.small.muted', p.Status),
          h('div.ctr-actions',
            btn('Deploy', () => this.deploy(p), 'primary small', 'rocket'),
            iconBtn('refresh', 'Restart all containers', () => this.runInTerminal(`cd ${q(this.projectDir(p))} && ${this.dockerCmd()} compose restart`)),
            iconBtn('log', 'Logs', () => this.showLogs({ name: p.Name, compose: this.projectDir(p) })),
            iconBtn('edit', 'Change deploy command', () => this.editDeploy(p))));
      })));
  }
  async deploy(p) {
    const cmd = this.deployCommand(p);
    const ok = await modal(`Deploy ${p.Name}`, h('div', h('p.muted', 'This runs in a new terminal tab so you can watch it:'), h('code.danger-cmd', cmd)),
      [{ label: 'Cancel', value: false }, { label: 'Deploy', value: true, cls: 'primary' }]);
    if (ok) this.runInTerminal(cmd);
  }
  async editDeploy(p) {
    const host = get('hosts', this.host.id);
    if (!host) return toast('Save this server first to customise deploy commands', 'error');
    const cmd = await promptDlg(`Deploy command for ${p.Name}`, 'Command (runs in a terminal)', this.deployCommand(p));
    if (cmd == null) return;
    put('hosts', { ...host, deploy: { ...(host.deploy || {}), [p.Name]: cmd.trim() } });
    this.host = get('hosts', this.host.id);
    toast('Deploy command saved');
  }

  renderPorts(d) {
    if (!d.ports.length) return null;
    return h('details.dash-sec', { open: true }, h('summary', icon('plug', 16), ' Ports in use'),
      h('p.muted.small', 'Which app is using which port. "Public" ports can be reached from the internet if the cloud firewall allows it; "Local only" ports are only reachable from the server itself (normal for apps behind Nginx/Caddy).'),
      h('div.table.compact.ports', d.ports.map((p) => h('div.trow.port',
        h('b.mono', String(p.port)),
        h('span', p.container ? h('span', icon('server', 12), ' ', p.container)
          : KNOWN_PORTS[p.port] ? `${KNOWN_PORTS[p.port]}${p.owner && p.owner !== '?' ? ` (${p.owner})` : ''}`
          : p.owner && p.owner !== '?' ? p.owner : h('span.muted', 'Another program (sudo needed to see its name)')),
        h('span.pill.' + (p.public ? 'warn' : 'dim'), p.public ? 'Public' : 'Local only')))));
  }

  async containerAction(action, c) {
    if (!SAFE_NAME.test(c.name)) return;
    if (action === 'stop' && !(await confirmDlg('Stop app', `Stop "${c.name}"? Anything it serves will be offline until you start it again.`, 'Stop', true))) return;
    toast(`${action === 'restart' ? 'Restarting' : action === 'stop' ? 'Stopping' : 'Starting'} ${c.name}…`);
    const r = await this.exec(`${this.dockerCmd()} ${action} ${q(c.name)} 2>&1`).catch((e) => ({ code: 1, stdout: e.message }));
    if (r.code === 0) toast(`${c.name}: done`); else this.showError(`docker ${action} ${c.name}`, r.stdout + r.stderr);
    this.refresh(true);
  }

  async showLogs(c) {
    if (!c.compose && !SAFE_NAME.test(c.name)) return;
    const pre = h('pre.logs-out', 'Loading…');
    const assistHost = { session: null };
    const fixBox = h('div');
    const reload = async () => {
      const r = await this.exec(c.compose ? `cd ${q(c.compose)} && ${this.dockerCmd()} compose logs --tail 200 --no-color 2>&1` : `${this.dockerCmd()} logs --tail 300 --timestamps ${q(c.name)} 2>&1`);
      pre.textContent = r.stdout || '(no output)';
      pre.scrollTop = pre.scrollHeight;
    };
    const explain = async () => {
      if (!ai.aiReady()) return toast('Add your AI key in Settings → AI assistant', 'error');
      fixBox.replaceChildren(h('div.row', h('div.spinner.small'), h('span.muted', 'Reading the logs…')));
      try {
        const fix = await ai.fixError({ command: `docker logs ${c.name}`, output: pre.textContent, host: this.host.address });
        fixBox.replaceChildren(h('div.assist.inline', h('p.assist-problem', fix.problem),
          (fix.steps || []).map((s) => h('div.assist-step', h('div.assist-body', h('div.muted.small', s.explain), h('code', s.command)),
            h('div.assist-actions', btn('Run in terminal', () => this.runInTerminal(s.command), 'primary', 'play'))))));
      } catch (e) { fixBox.replaceChildren(h('p.muted', e.message)); }
    };
    modal(`Logs: ${c.name}`, h('div', h('div.row', btn('Refresh', reload, '', 'refresh'), btn('Explain with AI', explain, '', 'sparkle')), pre, fixBox), [], { wide: true });
    reload();
  }

  shell(c) {
    if (!SAFE_NAME.test(c.name)) return;
    this.runInTerminal(`${this.dockerCmd()} exec -it ${c.name} sh -c 'command -v bash >/dev/null && exec bash || exec sh'`);
  }

  runInTerminal(cmd) {
    const t = this.app.openTerminal(this.host);
    const off = t.on('status', (st) => { if (st === 'connected') { off(); setTimeout(() => t.runCommand(cmd), 700); } });
  }

  showError(command, output) {
    const holder = { host: this.host, userInput: () => {}, focus: () => {}, runCommand: (cmd) => this.runInTerminal(cmd) };
    const panel = new FixPanel(holder);
    modal('Something went wrong', h('div', h('pre.logs-out.short', output.slice(-3000)), panel.el), [], { wide: true });
    panel.open({ command, output });
  }

  async dispose() {
    this.disposed = true; clearInterval(this.timer);
    if (this.connId) await native.call('closeConn', this.connId).catch(() => {});
    this.el.remove();
  }
}
