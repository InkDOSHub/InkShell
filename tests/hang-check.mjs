// HANG-CHECK (measure): two freezes seen by SHADOW-AUDIT. (A) `grep -c 99999` on an 8 MB file stopped the whole Node VM; (B) `apk add` of the catalog packages hung > 300 s in setup.
// Child process: boots the unkernel VM, does the setup, then runs the cases of one GROUP one after the other; every step writes a mark (hc-cur.json) and a heartbeat (hc-alive.json,
// from a timer: it stops when a WebAssembly program blocks the Node event loop) and the guest writes a trace to the host folder OUT (/mnt/out), so the driver (tests/hang-check-run.mjs)
// knows where a hung child stopped. GROUP: apk-dash | apk-bb (apk add of each PKG, /bin/sh = dash or BusyBox) | grep-wasm | grep-direct | grep-bb (grep on an 8 MB file, variations).
// node tests/hang-check.mjs DIR OUT GROUP [PKGS...]   (HC_START=n skips the first n cases; DIR from tests/m3-prep.sh; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { writeFileSync, appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const [DIR, OUT, GROUP, ...PKGS] = process.argv.slice(2);
const START = +(process.env.HC_START || 0);
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const mark = (o) => writeFileSync('hc-cur.json', JSON.stringify({ ...o, t: Date.now() }));
setInterval(() => writeFileSync('hc-alive.json', String(Date.now())), 2000).unref();
mark({ stage: 'boot' });
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true }, '/mnt/out': { fs: nodeFs(OUT) } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd, timeout, m) => {
  const t = performance.now(); let r; mark(m);
  try { r = await Promise.race([vm.exec('sh', ['-c', '. /etc/profile; export HOME=/root; ' + cmd], { user: 'root', cwd: '/root', timeout }), new Promise((ok) => setTimeout(() => ok({ stdout: '', stderr: 'host timeout', exitCode: -2 }), timeout + 5000))]); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), stdout: strip(r.stdout), code: r.exitCode, ms: performance.now() - t };
};
const must = async (cmd, to, stage) => { const r = await sh(cmd, to, { stage }); console.log(`$ ${cmd.slice(0, 160)}\n${r.out.slice(-400)}\n(exit ${r.code}, ${r.ms.toFixed(0)} ms)`); return r; };

// ---- setup: the overlay + catalog (BusyBox /bin/sh, as before the page's `inksh auto`), then the chosen /bin/sh
await must('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && echo setup-ok', 300000, 'inksoc-uk-setup');
const tr = await must('echo t > /mnt/out/trace-test && echo trace-ok', 30000, 'trace mount');
if (GROUP.startsWith('grep')) await must('apk add grep 2>&1 | tail -n 3; command -v grep', 300000, 'apk add grep');
const dash = GROUP === 'apk-dash' || GROUP === 'grep-wasm';
await must(dash ? 'inksh dash 2>&1 | tail -n 3' : 'inksh busybox 2>&1 | tail -n 3', 120000, dash ? 'inksh dash' : 'inksh busybox');
const shell = await must('readlink -f /bin/sh; busybox sh -c "grep -q shx /proc/mounts && echo mounted-dash || echo busybox"', 30000, 'which sh');

// ---- cases
const cases = [];
if (GROUP.startsWith('apk')) for (const p of PKGS) cases.push({ name: p, label: 'apk add ' + p, cmd: `busybox sh -x /usr/local/bin/apk add ${p}`, trace: true, to: 240000 });
else {
  const C = GROUP === 'grep-bb' ? 'busybox grep' : GROUP === 'grep-direct' ? '/usr/local/bin/grep' : 'grep';
  const g = (label, cmd) => cases.push({ name: label, label, cmd: cmd.split('$G').join(C), to: 90000 });
  g('-c many (99999)', '$G -c 99999 big.txt'); g('plain many', '$G 99999 big.txt | busybox wc -l'); g('-n many', '$G -n 99999 big.txt | busybox tail -n 1');
  g('-c one (1199999)', '$G -c 1199999 big.txt'); g('-n one anchored', '$G -n "^1199999$" big.txt'); g('-c none', '$G -c zzz big.txt; true'); g('-c all (.)', '$G -c . big.txt');
  g('-c many, 150k lines', '$G -c 99999 small.txt'); g('-c many, 1M lines', '$G -c 99999 mid.txt'); g('-c many, stdin', 'busybox cat big.txt | $G -c 99999');
  g('-c many -F', '$G -cF 99999 big.txt'); g('-c many -E', '$G -cE "99999" big.txt');
  g('-c many /root copy', 'cp big.txt /root/big.txt; $G -c 99999 /root/big.txt');
}
if (GROUP.startsWith('grep')) await must('mkdir -p /tmp/hc && cd /tmp/hc && busybox seq 1 1200000 > big.txt && busybox head -n 150000 big.txt > small.txt && busybox head -n 1000000 big.txt > mid.txt && busybox ls -l big.txt | busybox wc -l', 300000, 'fixture');
console.log('which sh:', shell.out.replace(/\n/g, ' | '), '| trace mount:', tr.out, '|', cases.length, 'cases, start at', START);
writeFileSync('hc-info.json', JSON.stringify({ group: GROUP, sh: shell.out.replace(/\n/g, ' | '), trace: /trace-ok/.test(tr.out), n: cases.length }));
for (let idx = START; idx < cases.length; idx++) {
  const { name, label, cmd, trace, to } = cases[idx];
  const log = `/mnt/out/case-${idx}.log`;
  const inner = trace ? `${cmd} > ${log} 2>&1 < /dev/null; echo "@@rc=$?"; busybox tail -n 3 ${log}` : `echo BEGIN > ${log}; ( ${cmd} ) > /tmp/o.txt 2> /tmp/e.txt < /dev/null; echo "@@rc=$?"; busybox head -c 300 /tmp/o.txt; echo END >> ${log}`;
  const script = `cd /tmp/hc 2>/dev/null || cd /root; busybox timeout ${Math.round(to / 1000) - 10} sh -c '${inner.replace(/'/g, `'\\''`)}'`;
  const r = await sh(script, to, { idx, name, label });
  const m = /@@rc=(\d+)\n?([\s\S]*)$/.exec(r.stdout);
  const status = r.code === -2 ? 'STUCK' : !m ? 'FAIL' : +m[1] === 0 ? 'OK' : +m[1] === 143 || +m[1] === 124 ? 'STUCK' : 'FAIL';
  const row = { idx, name, label, status, ms: r.ms, rc: m ? +m[1] : r.code, last: (m ? m[2] : r.out).trim().split('\n').slice(-2).join(' / ').slice(0, 160) };
  appendFileSync('hc-rows.jsonl', JSON.stringify(row) + '\n');
  console.log(`${status} ${label} ${r.ms.toFixed(0)} ms rc ${row.rc} | ${row.last}`);
  if (status === 'STUCK') process.exit(3); // the guest wedged with the event loop alive: the driver restarts at the next case
}
writeFileSync('hc-done', '1');
host.close();
process.exit(0);
