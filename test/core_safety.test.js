// Remote file names that would escape the download folder on Windows are skipped.
const { SshCore, safeLocalName } = require('../core/ssh-core');
const fs = require('fs');
const assert = require('assert');
(async () => {
  for (const [n, ok] of [['a.txt', true], ['..', false], ['.', false], ['../x', false], ['..\\x', false], ['a\u0000b', false], ['', false]]) assert.equal(safeLocalName(n), ok, n);
  const core = new SshCore(); const events = []; core.on('event', (e) => events.push(e));
  const base = { host: '127.0.0.1', port: 2222, username: 'tester', password: 'testpass' };
  let fp; try { await core.openConn(base); } catch (e) { fp = e.fingerprint; }
  const { connId } = await core.openConn({ ...base, knownFingerprints: [fp] });
  await core.exec(connId, `rm -rf ~/trav && mkdir ~/trav && echo ok > ~/trav/good.txt && echo bad > ~/trav/'..\\..\\evil.txt'`);
  fs.rmSync('/tmp/travdl', { recursive: true, force: true });
  await core.sftpDownload(connId, '/home/tester/trav', '/tmp/travdl', 't1');
  assert.deepEqual(fs.readdirSync('/tmp/travdl'), ['good.txt']);
  assert(events.some((e) => e.type === 'transfer' && e.error));
  // single-file download with an unsafe target name is refused
  await assert.rejects(core.sftpDownload(connId, '/home/tester/trav/good.txt', '/tmp/travdl/..', 't2'), /unsafe/);
  // concurrent first SFTP use opens one subsystem, not two
  const c = core.conns.get(connId); c.sftp = null;
  const lists = await Promise.all([1, 2, 3, 4, 5].map(() => core.sftpList(connId, '/home/tester/trav')));
  assert(lists.every((l) => l.length === 2));
  core.closeAll();
  console.log('ALL CORE SAFETY TESTS PASSED'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
