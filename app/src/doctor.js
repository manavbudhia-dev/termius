// Connection doctor: works out *why* a server can't be reached and says what to do, in plain words.
import { native } from './transport.js';
import { buildConnConfig, effectiveHost, get, hostTitle } from './vault.js';
import { h, icon, btn, modal, copyText } from './ui/dom.js';

const ORACLE_SSH_RULE = [
  'Oracle Console → Networking → Virtual Cloud Networks → your VCN',
  'Open the subnet → Security Lists → Default Security List → Add Ingress Rules',
  'Source CIDR: 0.0.0.0/0 (or your IP below + /32) · IP Protocol: TCP · Destination port: 22',
  'If the server uses Network Security Groups (NSG), add the same rule there',
];

async function myPublicIp() {
  try { const r = await native.call('http', { url: 'https://api.ipify.org?format=json', method: 'GET', headers: {} }); return JSON.parse(r.body).ip; }
  catch { return null; }
}

/** Run the checks. Returns [{ title, status: 'ok'|'fail'|'warn'|'info', detail, steps?, copy? }] */
export async function diagnose(host, error) {
  if (error?.code === 'CANCELLED' && error.cause) error = error.cause; // e.g. login dialog cancelled after a failed login
  const cfg = buildConnConfig(host);
  const e = effectiveHost(host);
  const checks = [];
  const add = (c) => { checks.push(c); return c; };
  const port = cfg.port;

  // 1. address
  const dns = await native.call('resolveHost', { host: cfg.host }).catch(() => ({ ok: false, error: 'ERROR' }));
  if (!dns.ok) {
    add({ title: 'Server address', status: 'fail', detail: `"${cfg.host}" could not be found.`,
      steps: ['Check the address for typos (Edit server).', 'If it is a domain, its DNS A record must point to the server IP. New DNS records can take a few minutes.'] });
    return checks;
  }
  add({ title: 'Server address', status: 'ok', detail: `${cfg.host} → ${dns.addresses.slice(0, 2).join(', ')}` });

  // 2. port
  const p = await native.call('probeTcp', { host: cfg.host, port, timeoutMs: 7000 }).catch(() => ({ state: 'error' }));
  if (p.state === 'timeout' || p.state === 'error') {
    const ip = await myPublicIp();
    const alt = port !== 22 ? await native.call('probeTcp', { host: cfg.host, port: 22, timeoutMs: 4000 }).catch(() => ({})) : {};
    add({ title: `Port ${port} (SSH)`, status: 'fail',
      detail: alt.state === 'open' ? `Port ${port} doesn't answer, but port 22 does. Your server probably uses port 22.` : `No answer from ${cfg.host}:${port} after 7 seconds. Something is blocking the connection, or the server is off.`,
      steps: alt.state === 'open' ? ['Edit server → remove the custom port (or set :22).'] : [
        'Make sure the VM is running (Oracle Console → Compute → Instances → state "Running") and the IP is its current public IP.',
        `Allow SSH in the firewall:`, ...ORACLE_SSH_RULE,
        ...(ip ? [`Your current public IP is ${ip}. If the rule only allows an old IP, update it to ${ip}/32.`] : []),
        'If the rule is already there, the VM\'s own firewall may block it: from the Oracle Cloud Shell or serial console run  sudo iptables -L INPUT -n | grep 22',
      ], copy: ip ? `${ip}/32` : null });
    return checks;
  }
  if (p.state === 'refused') {
    add({ title: `Port ${port} (SSH)`, status: 'fail', detail: `The server is reachable but nothing is listening on port ${port}.`,
      steps: ['SSH may use a different port: try the port you normally use (address like ubuntu@IP:2222).', 'Or the SSH service is stopped: from the Oracle Cloud Shell / serial console run  sudo systemctl start ssh'] });
    return checks;
  }
  const isSsh = /^SSH-/.test(p.banner || '');
  add({ title: `Port ${port} (SSH)`, status: isSsh || !p.banner ? 'ok' : 'warn', detail: isSsh ? `Open · ${p.banner} · ${p.ms} ms` : p.banner ? `Something answers, but it isn't SSH: "${p.banner.slice(0, 60)}"` : `Open · ${p.ms} ms` });

  // 3. login
  const key = get('keys', e.keyId || get('identities', e.identityId)?.keyId);
  const user = cfg.username;
  if (error?.code === 'AUTH_FAILED' || /auth/i.test(error?.message || '')) {
    const steps = [];
    if (!user) steps.push('No username is set. Oracle Ubuntu uses "ubuntu", Oracle Linux uses "opc", AWS uses "ec2-user" or "ubuntu".');
    else if (!['ubuntu', 'opc', 'ec2-user', 'root', 'admin'].includes(user)) steps.push(`Username is "${user}". Cloud servers usually use "ubuntu" (Oracle Ubuntu) or "opc" (Oracle Linux).`);
    else if (user === 'root') steps.push('Most cloud servers block direct root login. Try "ubuntu" or "opc".');
    if (!key && !cfg.password) steps.push('No password or key is set for this server. Oracle/AWS servers need the SSH key file you downloaded when creating the server.');
    if (!key && cfg.password) steps.push('A password is set, but Oracle and AWS servers turn password login off. Use the SSH key file instead (Edit server → SSH key).');
    if (key) steps.push(`Key "${key.label}" was offered and refused. Make sure it is the key you chose when creating this server (Oracle: the "ssh-key-YYYY-MM-DD.key" file).`);
    if (key?.passphrase === undefined && /ENCRYPTED|Proc-Type: 4/.test(key?.privateKey || '')) steps.push('This key is passphrase-protected. Add the passphrase in Keys & logins.');
    add({ title: 'Login', status: 'fail', detail: `The server rejected the login for "${user || '(no user)'}".`, steps });
  } else if (error?.code === 'HOSTKEY_MISMATCH') {
    add({ title: 'Server identity', status: 'warn', detail: 'The server presented a different host key than last time.', steps: ['Expected if you rebuilt or reinstalled the server. Otherwise, don\'t connect: someone could be intercepting the connection.', 'To accept the new key: Trusted servers → remove the old entry, then connect again.'] });
  } else if (error) {
    add({ title: 'Connection', status: 'warn', detail: error.message || String(error) });
  } else {
    add({ title: 'Login', status: 'info', detail: `Will log in as "${user || '?'}" with ${key ? `key "${key.label}"` : cfg.password ? 'a password' : 'no saved credentials (you will be asked)'}.` });
  }
  if (cfg.jump) add({ title: 'Jump host', status: 'info', detail: `This server is reached through ${cfg.jump.length} jump host(s). If those fail, run the doctor on the jump host too.` });
  return checks;
}

const ICON = { ok: ['check', 'ok'], fail: ['x', 'fail'], warn: ['bolt', 'warn'], info: ['eye', 'info'] };

/** Show the doctor dialog for a host; onEdit/onRetry are optional actions. */
export async function showDoctor(host, error, { onEdit, onRetry } = {}) {
  const list = h('div.doctor', h('div.row', h('div.spinner.small'), h('span.muted', `Checking ${hostTitle(host)}…`)));
  const p = modal('Connection doctor', list, [
    onEdit ? { label: 'Edit server', onClick: () => { setTimeout(onEdit); return true; } } : null,
    onRetry ? { label: 'Try again', cls: 'primary', onClick: () => { setTimeout(onRetry); return true; } } : null,
  ].filter(Boolean), { wide: true });
  const checks = await diagnose(host, error);
  list.replaceChildren(...checks.map((c) => h('div.check.' + c.status,
    h('div.check-ico', icon(ICON[c.status][0], 16)),
    h('div.check-main', h('b', c.title), h('div', c.detail),
      c.steps ? h('ol', c.steps.map((s) => h('li', s))) : null,
      c.copy ? btn(`Copy ${c.copy}`, () => copyText(c.copy), 'small', 'copy') : null))));
  return p;
}
