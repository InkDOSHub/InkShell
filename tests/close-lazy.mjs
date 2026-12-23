// CLOSE-LAZY: a close of a file a program opened read-only (regular file or folder), and gnulib's close of stdout/stderr at
// exit, changes nothing anyone else can see, so the bridge sends those closes 32 at a time in ONE call of the guest stub
// (nr 1004) instead of one call each; exit_group closes the rest. ~1500 of realbench's ~9200 bridge calls were closes.
// Before (INK_NOLAZYCLOSE=1 in the program's environment) vs after, same guest, through InkShell's own bridge (serveInkWasi)
// in Node: outputs identical (and equal to BusyBox where it has the tool), bridge calls per program smaller, no EMFILE when one
// program opens thousands of files, a deleted file's space comes back, a child of dash does not inherit closed fds.
// node tests/close-lazy.mjs DIR   (DIR from tests/m3-prep.sh DIR dash grep diffutils tar gzip hashtools, plus DIR/lua.tgz)
import { appendFileSync, writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
let prof = [];
const host = serveInkWasi(vm.vsock, { log: () => {}, profOut: (l) => prof.push(l) });
const sh = async (cmd) => {
  const t0 = performance.now(); let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 150000 }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), ms: Math.round(performance.now() - t0) };
};
const inst = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && export INKSOC_RETRY_WAIT=0 INKSOC_LIMIT_WAIT=0 && apk add dash grep diffutils tar gzip hashtools 2>&1 | grep -c "^OK"');
const prep = await sh('mkdir -p w && cd w && tar -xzf /mnt/m3/lua.tgz && mkdir r && tar -xzf /mnt/m3/lua.tgz -C r && mkdir many && ' +
  'i=0; while [ $i -lt 3000 ]; do echo "line $i" > many/f$i; i=$((i+1)); done; echo prep ok');
console.log(inst.out, prep.out);
const D = '/usr/local/bin/dash';
// [name, WASM command, BusyBox command giving the same output (or '')]
const C = [
  ['grep -c loop', `${D} -c 'for f in lua-5.4.6/src/*.c; do echo "$(grep -c include $f) $f"; done'`, `for f in lua-5.4.6/src/*.c; do echo "$(busybox grep -c include $f) $f"; done`],
  ['grep 3000 files', 'grep -c line many/* | wc -l; grep -h "line 2999" many/*', ''],
  ['diff -r', 'diff -r lua-5.4.6 r/lua-5.4.6; echo rc=$?', 'busybox diff -r lua-5.4.6 r/lua-5.4.6; echo rc=$?'],
  ['sha256sum 3000', 'sha256sum many/* | sha256sum', 'busybox sha256sum many/* | busybox sha256sum'],
  ['tar + restore', 'tar -czf b.tgz lua-5.4.6 && rm -rf rs && mkdir rs && tar -xzf b.tgz -C rs && diff -r lua-5.4.6 rs/lua-5.4.6 && echo identical', ''],
  ['rm frees space', `yes 0123456789abcdef | head -c 30000000 > big && a=$(df -k . | awk 'NR==2{print $4}') && ${D} -c 'exec 3< big; read -r l <&3 || :; exec 3<&-; head -c 1 big >/dev/null; rm big; b=$(df -k . | awk "NR==2{print \\$4}"); [ $((b - '$a')) -gt 25000 ] && echo freed || echo "held $b"'`, ''],
  ['child fds', `${D} -c 'while read -r l; do :; done < lua-5.4.6/README; for f in lua-5.4.6/src/*.h; do read -r l < $f; done; ls /proc/self/fd | wc -l'`, ''],
  ['dash redirect', `${D} -c 'head -n 3 lua-5.4.6/README > o; cat o; grep -c . lua-5.4.6/README > o2 2>&1; cat o2; { head -c 5 lua-5.4.6/README; echo; } >> o; cat o | wc -l'`, `sh -c 'busybox head -n 3 lua-5.4.6/README > o; cat o; busybox grep -c . lua-5.4.6/README > o2 2>&1; cat o2; { busybox head -c 5 lua-5.4.6/README; echo; } >> o; cat o | wc -l'`],
  ['stdout error', `${D} -c 'grep -c . lua-5.4.6/README > /dev/full; echo rc=$?'`, ''],
];
const res = []; let bad = 0;
for (const [name, cmd, bb] of C) {
  const t = { b: 1e9, a: 1e9, ob: null, oa: null };
  for (let i = 0; i < 2; i++) for (const env of ['INK_NOLAZYCLOSE=1', 'LAZYCLOSE=1']) {
    const r = await sh(`cd w && export ${env} && ${cmd}`); const k = env[0] === 'I' ? 'b' : 'a';
    t[k] = Math.min(t[k], r.ms); if (t['o' + k] === null) t['o' + k] = r.out; else if (t['o' + k] !== r.out) t['o' + k] += ' [UNSTABLE]';
  }
  const ref = bb ? (await sh(`cd w && ${bb}`)).out : t.ob;
  console.log(`${name}: before ${t.b} ms, after ${t.a} ms`);
  const ok = t.oa === t.ob && t.oa === ref && !/UNSTABLE|exec failed|Too many|EMFILE/.test(t.oa);
  if (!ok) bad++;
  res.push(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(16)} before ${String(t.b).padStart(5)} ms, after ${String(t.a).padStart(5)} ms` +
    (ok ? '' : ` | before: ${t.ob.slice(-120)} | after: ${t.oa.slice(-120)} | ref: ${String(ref).slice(-120)}`));
}
// bridge calls per program: WASI-PROF's lines over 20 programs each (100 greps from BusyBox sh; earlier programs shift the windows)
const calls = {};
for (const env of ['INK_NOLAZYCLOSE=1', 'LAZYCLOSE=1']) {
  prof = [];
  await sh(`cd w && export ${env} && i=0; while [ $i -lt 100 ]; do grep -c include lua-5.4.6/src/lapi.c >/dev/null; i=$((i+1)); done`);
  const v = prof.map((l) => l.match(/\(([\d.]+) calls,/)).filter(Boolean).map((m) => Number(m[1])); // windows of 20 programs: the smallest is greps only
  calls[env[0] === 'I' ? 'b' : 'a'] = v.length ? Math.min(...v) : NaN;
}
const fewer = calls.a < calls.b;
if (!fewer) bad++;
res.push(`${fewer ? 'OK  ' : 'FAIL'} calls per grep  before ${calls.b}, after ${calls.a} (bridge calls of one program, smaller is better)`);
const l = `=== SUMMARY ===\nCLOSE-LAZY [Node ${process.version}, bridge + guest stub nr 1004]: ${bad ? bad + ' FAIL' : 'OK'} (ms, smaller is better; before = INK_NOLAZYCLOSE=1)\n${res.join('\n')}`;
console.log(l); writeFileSync('close-lazy-summary.txt', l + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
