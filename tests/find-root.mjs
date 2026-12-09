// FIND-ROOT: owner iPhone 10/12: `find / -xdev | wc -l` with the catalog findutils printed "Error: /: other error", count 0 (uutils find -xdev:
// walkdir same_file_system is not supported on WASI). The dispatcher /usr/local/sbin/find sends -xdev/-mount calls to BusyBox find. This test runs
// find on root-like paths through the dispatcher, the WebAssembly find directly (the cause) and BusyBox, plus ls/du/grep root-path sanity.
// node tests/find-root.mjs DIR   (DIR from tests/m3-prep.sh with findutils coreutils grep; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd, timeout = 240000) => {
  const t = performance.now(); let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; export HOME=/root; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), code: r.exitCode, ms: performance.now() - t };
};
// run CMD (stdout to a file, stderr to another): exit code, line count, first stderr line, time
const run = async (cmd) => {
  const r = await sh(`( ${cmd} ) > /tmp/fr.o 2> /tmp/fr.e; echo "rc=$?"; busybox wc -l < /tmp/fr.o; busybox head -n1 /tmp/fr.e`);
  const [a, b, ...e] = r.out.split('\n');
  return { rc: +(/rc=(\d+)/.exec(a) || [0, -1])[1], n: parseInt(b, 10) || 0, err: e.join(' ').slice(0, 90), ms: r.ms };
};
const res = [], info = [];
const ok = (c, t) => res.push([c, t]);

const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add findutils coreutils grep 2>&1 | grep -E "^(OK|ERROR)|rror"; ls -l /usr/local/bin/find /usr/local/sbin/find', 600000);
ok(/OK/.test(setup.out), 'apk add findutils coreutils grep');
await sh('mkdir -p /root/ft/a/b; echo x > /root/ft/a/x; echo y > /root/ft/a/b/y; touch /root/ft/x; /usr/local/bin/find /etc -maxdepth 0; coreutils ls /etc > /dev/null'); // warm up (module compile)
const cv = await sh('command -v find');
ok(cv.out === '/usr/local/sbin/find', `command -v find = ${cv.out}`);

// the cause: the WebAssembly find with -xdev (informational; expected rc 1 + "other error")
for (const [name, cmd] of [['wasm find / -xdev', '/usr/local/bin/find / -xdev'], ['wasm find / -mount', '/usr/local/bin/find / -mount'], ['wasm find /root -xdev', '/usr/local/bin/find /root -xdev']]) {
  const r = await run(cmd); info.push(`CAUSE ${name}: rc ${r.rc}, ${r.n} lines, stderr "${r.err}"`);
}
// dispatcher (find) vs BusyBox (busybox find): same exit code and a count within a tolerance
const cmp = async (name, args, tol, needPositive = true) => {
  const d = await run('find ' + args), b = await run('busybox find ' + args.replace('-mount', '-xdev'));
  const good = d.rc === b.rc && Math.abs(d.n - b.n) <= tol && (!needPositive || d.n > 0);
  ok(good, `find ${args}: ${d.n} lines rc ${d.rc} ${d.ms.toFixed(0)} ms | BusyBox ${b.n} lines rc ${b.rc} ${b.ms.toFixed(0)} ms${good ? '' : ' | stderr ' + d.err}`);
};
await cmp('xdev root', '/ -xdev', 100);
await cmp('mount root', '/ -mount', 100); // the dispatcher turns -mount into -xdev for BusyBox
await cmp('xdev etc', '/etc -xdev', 0);
await cmp('root', '/root', 0);
await cmp('ft', '/root/ft', 0);
await cmp('ft name', '/root/ft -name x', 0);
await cmp('maxdepth 1 /', '/ -maxdepth 1', 3);
await cmp('maxdepth 2 /etc', '/etc -maxdepth 2', 0);
await cmp('proc maxdepth 1', '/proc -maxdepth 1', 60);
await cmp('sys maxdepth 2', '/sys -maxdepth 2', 60);
const dot = await run('cd /root/ft && find . -name x'), dotb = await run('cd /root/ft && busybox find . -name x');
ok(dot.rc === 0 && dot.n === 2 && dot.n === dotb.n, `cd /root/ft && find . -name x: ${dot.n} lines rc ${dot.rc} (BusyBox ${dotb.n})`);
// the whole tree through the WebAssembly find (no -xdev): informational (proc/sys noise), must not die at once
const all = await run('/usr/local/bin/find /'), allb = await run('busybox find /');
info.push(`wasm find / (no -xdev): rc ${all.rc}, ${all.n} lines, ${all.ms.toFixed(0)} ms, stderr "${all.err}" | BusyBox rc ${allb.rc}, ${allb.n} lines, ${allb.ms.toFixed(0)} ms`);
ok(all.n > 100, `wasm find / lists the tree (${all.n} lines)`);

// other catalog tools that shadow BusyBox, root-like paths (installed ones; exit code and count against busybox)
const same = async (name, wcmd, bcmd, tol, soft = false) => {
  const w = await run(wcmd), b = await run(bcmd);
  const good = w.rc === b.rc && Math.abs(w.n - b.n) <= tol;
  const msg = `${name}: ${w.n} lines rc ${w.rc} | BusyBox ${b.n} lines rc ${b.rc}${good ? '' : ' | stderr ' + w.err}`;
  if (soft && !good) info.push('DIFF ' + msg); else ok(good, msg); // soft: a known behaviour difference (GNU-like grep -r does not follow symlinks), listed, not failed
};
await same('ls /', 'ls /', 'busybox ls /', 0);
await same('ls -l /etc', 'ls -l /etc', 'busybox ls -l /etc', 0);
await same('ls -a /root', 'ls -a /root', 'busybox ls -a /root', 0);
await same('du -s /root', 'du -s /root', 'busybox du -s /root', 0);
await same('du -s /etc', 'du -s /etc', 'busybox du -s /etc', 0);
await same('grep -r root /etc', 'grep -rl root /etc', 'busybox grep -rl root /etc', 0, true);
await same('grep -rc x /root/ft', 'grep -r x /root/ft', 'busybox grep -r x /root/ft', 0);
await same('wc via cat /etc/passwd', 'wc -l /etc/passwd', 'busybox wc -l /etc/passwd', 0);
await same('stat -c %n /', 'stat -c %n /', 'busybox stat -c %n /', 0);

const out = ['=== SUMMARY ===', ...res.map(([c, t]) => `${c ? 'OK  ' : 'FAIL'} [CI-Node] ${t}`), ...info.map((t) => 'INFO [CI-Node] ' + t)];
const text = out.join('\n'); console.log(text);
writeFileSync('find-root-summary.txt', text + '\n');
host.close();
process.exit(res.some((r) => !r[0]) ? 1 : 0);
