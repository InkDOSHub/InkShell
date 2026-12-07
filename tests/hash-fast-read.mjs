// HASH-FAST step 1b: in the unkernel guest (Node, InkShell's bridge), is sha256sum's time the hash or the file read?
// The same 32 MB file: `wc -l` (catalog WebAssembly, reads every byte, almost no work) vs `sha256sum` (catalog hashsum.wasm).
// If the read takes most of the time, WebCrypto cannot make sha256sum much faster. node tests/hash-fast-read.mjs DIR
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: (m) => console.log('[inkwasi] ' + m) });
const sh = async (cmd, timeout = 300000) => {
  let r; const t0 = Date.now();
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, ''), ms = Date.now() - t0;
  console.log(`$ ${cmd}\n${out.slice(-600)}\n(exit ${r.exitCode}, ${ms} ms)`);
  return { out, code: r.exitCode, ms };
};
const best = async (cmd) => { let m = 1e9, o; for (let i = 0; i < 3; i++) { o = await sh(cmd); m = Math.min(m, o.ms); } return { ...o, ms: m }; };

const res = [];
const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add hashtools coreutils 2>&1 | grep -E "^(OK|ERROR)"', 600000);
res.push([/OK/.test(setup.out), 'apk add hashtools coreutils']);
await sh('head -c 33554432 /dev/urandom > /root/f && ls -l /root/f');
const empty = await best('true');
const wc = await best('/usr/local/bin/wc -l /root/f');
const h = await best('/usr/local/bin/sha256sum /root/f');
const bb = await best('busybox sha256sum /root/f');
const same = h.out.split(/\s/)[0] === bb.out.split(/\s/)[0];
res.push([same && h.code === 0 && wc.code === 0, 'sha256sum (WASM) = busybox sha256sum']);
const net = (x) => Math.max(1, x.ms - empty.ms), rate = (x) => (32 / (net(x) / 1000)).toFixed(0) + ' MB/s';
const readShare = Math.min(100, Math.round((100 * net(wc)) / net(h)));
const fails = res.filter((r) => !r[0]).length;
const sum = ['=== SUMMARY ===', ...res.map((r) => (r[0] ? 'OK   ' : 'FAIL ') + r[1]),
  `32 MB in the guest [CI-Node], best of 3, minus an empty exec (${empty.ms} ms): wc -l (read only) ${net(wc)} ms = ${rate(wc)}; sha256sum (hashsum.wasm) ${net(h)} ms = ${rate(h)}; busybox sha256sum ${net(bb)} ms`,
  `the read is ${readShare}% of sha256sum's time: with an instant hash sha256sum would be at most ${(net(h) / net(wc)).toFixed(1)}x faster`];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
