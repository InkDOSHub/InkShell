// CALL-TRIM: calls a program need not make to the guest. HELLO-STAT: stdio's fstat of 0-2 at start is answered from HELLO-PREFETCH's
// stat (SC_TTL ms). Preopen flags: wasi-libc asks fd_fdstat_get of the folder before each open (F_GETFL); the bridge opened it, so it
// knows. STDIN-EOF: "prog < file" read less than asked = the end; the read that only finds 0 is answered here. grep 7 -> 4 calls,
// wc < file 4 -> 3. Before (INK_NOCALLTRIM=1 in the program's environment) vs after, same guest, through InkShell's own bridge
// (serveInkWasi) in Node: outputs identical (and equal to BusyBox where it has the tool), calls per program smaller.
// node tests/call-trim.mjs DIR   (DIR from tests/m3-prep.sh DIR dash grep coreutils sed, plus DIR/lua.tgz)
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
const inst = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add dash grep coreutils sed 2>&1 | grep -c "^OK"');
const prep = await sh('mkdir -p w && cd w && tar -xzf /mnt/m3/lua.tgz && cat lua-5.4.6/src/*.c > big.c && printf "b 2\\na 1\\nc 3\\n" > s && : > e0 && echo prep ok');
console.log(inst.out, prep.out);
const D = '/usr/local/bin/dash';
// [name, WASM command, BusyBox command giving the same output (or '')]
const C = [
  ['report loop', `${D} -c 'for f in lua-5.4.6/src/*.c; do n=$(wc -l < $f); g=$(grep -c include $f); echo "\${f##*/} $n $g"; done | sort -k2 -n -r | head -n 5'`,
    `for f in lua-5.4.6/src/*.c; do n=$(busybox wc -l < $f); g=$(busybox grep -c include $f); echo "\${f##*/} $n $g"; done | busybox sort -k2 -n -r | head -n 5`],
  ['wc < files', `${D} -c 'wc -l < big.c; wc -c < e0; wc -w < s; wc -l < /proc/version'`, `busybox wc -l < big.c; busybox wc -c < e0; busybox wc -w < s; busybox wc -l < /proc/version`],
  ['stdin shared', `${D} -c '{ sed -n 1p; wc -l; } < s; { read -r a; wc -l; } < s'`, `sh -c '{ busybox sed -n 1p; busybox wc -l; } < s; { read -r a; busybox wc -l; } < s'`],
  ['stdin grows', `${D} -c 'cp s g; { wc -l; echo "d 4" >> g; wc -l; } < g'`, `sh -c 'cp s g; { busybox wc -l; echo "d 4" >> g; busybox wc -l; } < g'`],
  ['read loop', `${D} -c 'n=0; while read -r l; do n=$((n+1)); done < lua-5.4.6/src/lapi.c; echo $n'`, `busybox wc -l < lua-5.4.6/src/lapi.c`],
  ['stdout stat', `${D} -c 'cp s o; cat s >> o; wc -l < o; grep -c . s > o2; cat o2'`, `sh -c 'cp s o; cat s >> o; busybox wc -l < o; busybox grep -c . s > o2; cat o2'`],
  ['sed + sort', `${D} -c 'sed s/lua/LUA/g lua-5.4.6/src/lapi.c | grep -c LUA; sort -k2 -n s; cut -d" " -f1 s | tr a-z A-Z'`,
    `busybox sed s/lua/LUA/g lua-5.4.6/src/lapi.c | busybox grep -c LUA; busybox sort -k2 -n s; busybox cut -d" " -f1 s | busybox tr a-z A-Z`],
  ['opens in a loop', `${D} -c 'for f in lua-5.4.6/src/*.h; do grep -c define $f; done | sort -n | uniq -c | wc -l'`, `for f in lua-5.4.6/src/*.h; do busybox grep -c define $f; done | busybox sort -n | busybox uniq -c | busybox wc -l`],
];
const res = []; let bad = 0;
for (const [name, cmd, bb] of C) {
  const t = { b: 1e9, a: 1e9, ob: null, oa: null };
  for (let i = 0; i < 2; i++) for (const env of ['INK_NOCALLTRIM=1', 'CALLTRIM=1']) {
    const r = await sh(`cd w && export ${env} && ${cmd}`); const k = env[0] === 'I' ? 'b' : 'a';
    t[k] = Math.min(t[k], r.ms); if (t['o' + k] === null) t['o' + k] = r.out; else if (t['o' + k] !== r.out) t['o' + k] += ' [UNSTABLE]';
  }
  const ref = bb ? (await sh(`cd w && ${bb}`)).out : t.ob;
  const ok = t.oa === t.ob && t.oa === ref && !/UNSTABLE|exec failed/.test(t.oa);
  if (!ok) bad++;
  console.log(`${name}: before ${t.b} ms, after ${t.a} ms`);
  res.push(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(16)} before ${String(t.b).padStart(5)} ms, after ${String(t.a).padStart(5)} ms` +
    (ok ? '' : ` | before: ${t.ob.slice(-160)} | after: ${t.oa.slice(-160)} | ref: ${String(ref).slice(-160)}`));
}
// bridge calls per program: WASI-PROF's lines over 20 programs each (100 runs from BusyBox sh; earlier programs shift the windows: the smallest)
for (const [name, c] of [['grep', 'grep -c include lua-5.4.6/src/lapi.c >/dev/null'], ['wc < file', 'wc -l < lua-5.4.6/src/lapi.c >/dev/null']]) {
  const calls = {};
  for (const env of ['INK_NOCALLTRIM=1', 'CALLTRIM=1']) {
    prof = [];
    await sh(`cd w && export ${env} && i=0; while [ $i -lt 100 ]; do ${c}; i=$((i+1)); done`);
    const v = prof.map((l) => l.match(/\(([\d.]+) calls,/)).filter(Boolean).map((m) => Number(m[1]));
    calls[env[0] === 'I' ? 'b' : 'a'] = v.length ? Math.min(...v) : NaN;
  }
  const fewer = calls.a < calls.b;
  if (!fewer) bad++;
  res.push(`${fewer ? 'OK  ' : 'FAIL'} calls ${name.padEnd(10)} before ${calls.b}, after ${calls.a} (bridge calls of one program, smaller is better)`);
}
const l = `=== SUMMARY ===\nCALL-TRIM [Node ${process.version}, bridge]: ${bad ? bad + ' FAIL' : 'OK'} (ms, smaller is better; before = INK_NOCALLTRIM=1)\n${res.join('\n')}`;
console.log(l); writeFileSync('call-trim-summary.txt', l + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
