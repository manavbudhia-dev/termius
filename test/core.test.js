// Integration test for core against a local sshd on :2222 (user tester/testpass)
const { SshCore } = require('../core/ssh-core');
const net = require('net');
const assert = require('assert');

const base = { host: '127.0.0.1', port: 2222, username: 'tester', password: 'testpass' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const core = new SshCore();
  const events = [];
  core.on('event', (e) => events.push(e));

  // 1. unknown host key
  let fp;
  try { await core.openConn(base); assert.fail('should require hostkey'); }
  catch (e) { assert.equal(e.code, 'HOSTKEY_UNKNOWN'); fp = e.fingerprint; console.log('ok hostkey unknown', fp); }
  // 2. mismatch
  try { await core.openConn({ ...base, knownFingerprints: ['SHA256:bogus'] }); assert.fail(); }
  catch (e) { assert.equal(e.code, 'HOSTKEY_MISMATCH'); console.log('ok mismatch'); }
  // 3. wrong password
  try { await core.openConn({ ...base, password: 'nope', knownFingerprints: [fp] }); assert.fail(); }
  catch (e) { assert.equal(e.code, 'AUTH_FAILED'); console.log('ok auth failed'); }

  const cfg = { ...base, knownFingerprints: [fp] };
  const { connId } = await core.openConn(cfg);
  // exec
  const r = await core.exec(connId, 'echo hello && whoami');
  assert.match(r.stdout, /hello\ntester/); console.log('ok exec');
  // shell
  const { sid } = await core.shell(connId, { cols: 100, rows: 30 });
  await core.write(sid, 'echo SHELL_$((40+2))\n');
  await sleep(800);
  assert(events.some((e) => e.type === 'data' && e.sid === sid && e.data.includes('SHELL_42'))); console.log('ok shell');
  await core.write(sid, 'stty size\n'); await sleep(500);
  assert(events.some((e) => e.type === 'data' && e.data.includes('30 100'))); console.log('ok pty size');
  await core.resize(sid, 120, 40); await core.write(sid, 'stty size\n'); await sleep(500);
  assert(events.some((e) => e.type === 'data' && e.data.includes('40 120'))); console.log('ok resize');

  // sftp
  const home = await core.sftpRealpath(connId, '.');
  await core.sftpWriteFile(connId, home + '/t.txt', Buffer.from('abc').toString('base64'));
  await core.sftpWriteFile(connId, home + '/t.txt', Buffer.from('def').toString('base64'), { append: true });
  assert.equal(Buffer.from(await core.sftpReadFile(connId, home + '/t.txt'), 'base64').toString(), 'abcdef');
  await core.sftpMkdir(connId, home + '/d1'); await core.sftpWriteFile(connId, home + '/d1/x', 'eA==');
  await core.sftpRename(connId, home + '/t.txt', home + '/d1/t2.txt');
  await core.sftpChmod(connId, home + '/d1/t2.txt', 0o600);
  const ls = await core.sftpList(connId, home + '/d1');
  assert.deepEqual(ls.map((f) => f.name), ['t2.txt', 'x']); assert.equal(ls[0].mode, 0o600);
  require('fs').writeFileSync('/tmp/up.bin', Buffer.alloc(300000, 7));
  await core.sftpUpload(connId, '/tmp/up.bin', home + '/d1/up.bin', 'tr1');
  await core.sftpDownload(connId, home + '/d1', '/tmp/dl1', 'tr2');
  assert.equal(require('fs').statSync('/tmp/dl1/up.bin').size, 300000);
  assert(events.some((e) => e.type === 'transfer' && e.finished));
  await core.sftpRemoveRecursive(connId, home + '/d1');
  assert(!(await core.sftpList(connId, home)).some((f) => f.name === 'd1')); console.log('ok sftp');

  // local forward to sshd itself
  const L = await core.forwardStart(connId, { type: 'L', bindPort: 0, destHost: '127.0.0.1', destPort: 2222 });
  const banner = await new Promise((res) => { const s = net.connect(L.bindPort, '127.0.0.1'); s.once('data', (d) => { res(d.toString()); s.destroy(); }); });
  assert.match(banner, /^SSH-2.0/); console.log('ok local forward');
  // dynamic SOCKS
  const D = await core.forwardStart(connId, { type: 'D', bindPort: 0 });
  const sb = await new Promise((res) => {
    const s = net.connect(D.bindPort, '127.0.0.1', () => s.write(Buffer.from([5, 1, 0])));
    let st = 0;
    s.on('data', (d) => {
      if (st === 0) { st = 1; const h = Buffer.from('localhost'); s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([0x08, 0xae])])); }
      else if (st === 1) { st = 2; if (d.length > 10) { res(d.slice(10).toString()); s.destroy(); } }
      else { res(d.toString()); s.destroy(); }
    });
  });
  assert.match(sb, /SSH-2.0/); console.log('ok socks');
  // remote forward: remote 127.0.0.1:R -> local echo server
  const echo = net.createServer((s) => s.pipe(s)).listen(0);
  await sleep(100);
  const R = await core.forwardStart(connId, { type: 'R', bindPort: 0, destHost: '127.0.0.1', destPort: echo.address().port });
  const rr = await core.exec(connId, `echo ping | timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/${R.bindPort}; cat >&3; read -t 2 l <&3; echo $l'`);
  assert.match(rr.stdout, /ping/); console.log('ok remote forward', R.bindPort);
  assert.equal((await core.listForwards()).length, 3);

  // jump host: connect through itself
  const j = await core.openConn({ ...cfg, jump: [cfg] });
  assert.match((await core.exec(j.connId, 'echo viajump')).stdout, /viajump/); console.log('ok jump');

  // key auth
  const { execSync } = require('child_process');
  execSync('rm -f /tmp/k1 /tmp/k1.pub; ssh-keygen -t ed25519 -N "" -f /tmp/k1 -q');
  await core.exec(connId, `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${require('fs').readFileSync('/tmp/k1.pub', 'utf8').trim()}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`);
  const k = await core.openConn({ ...base, password: undefined, privateKey: require('fs').readFileSync('/tmp/k1', 'utf8'), knownFingerprints: [fp] });
  assert.match((await core.exec(k.connId, 'echo keyok')).stdout, /keyok/); console.log('ok key auth');

  core.closeAll(); echo.close();
  await sleep(200);
  console.log('ALL CORE TESTS PASSED');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
