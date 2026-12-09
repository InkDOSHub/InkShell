// STAT-MANY (measure only, no fix): metadata operations on a big folder (10,000 files in 200 folders) through the unkernel guest bridge.
// find / ls -lR / du -s with BusyBox (kernel-native) vs the WebAssembly catalog programs (uutils find, uutils coreutils ls and du), and git status
// (WebAssembly git, no native one offline), on /root (data disk) and /tmp. Counters from serveInkWasi opts.prof (opt-in): stat, getdents, open, close calls and ms per call.
// node tests/stat-many.mjs DIR   (DIR from tests/m3-prep.sh with coreutils findutils git; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync, writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2], DIRS = 200, PER = 50, FILES = DIRS * PER;
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const logs = [];
const host = serveInkWasi(vm.vsock, { prof: true, log: (m) => logs.push(m) });
const sh = async (cmd, timeout = 300000) => {
  const t = performance.now(); let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; export HOME=/root; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), code: r.exitCode, ms: performance.now() - t };
};
const must = async (cmd, to) => { const r = await sh(cmd, to); console.log(`$ ${cmd.slice(0, 200)}\n${r.out.slice(-400)}\n(exit ${r.code}, ${r.ms.toFixed(0)} ms)`); return r; };

// bridge counters of every WebAssembly program that ran during one command (worker side: pre + wait + post per call kind; host side: guest round trip)
const GROUPS = { stat: [4, 5, 6, 262, 332, 1000], nstat: [262], batch: [1000], getdents: [217], open: [257, 2], close: [3], write: [1, 20] };
const NAMES = { 0: 'read', 1: 'write', 3: 'close', 4: 'stat', 5: 'fstat', 6: 'lstat', 8: 'lseek', 16: 'ioctl', 21: 'access', 72: 'fcntl', 79: 'getcwd', 89: 'readlink', 217: 'getdents64', 257: 'openat', 262: 'newfstatat', 1000: 'statbatch', 269: 'faccessat', 332: 'statx' };
const settle = async () => { let n = -1; for (let i = 0; i < 20 && n !== logs.length; i++) { n = logs.length; await new Promise((ok) => setTimeout(ok, 300)); } }; // a program's IO record arrives after its exit
const meas = async (cmd, to) => {
  await settle();
  const l0 = logs.length, r = await sh(cmd, to);
  await settle();
  const ops = {}, hops = {};
  for (const l of logs.slice(l0)) {
    const m = /: IO (\{.*\})$/.exec(l); if (!m) continue;
    const io = JSON.parse(m[1]);
    for (const [nr, e] of Object.entries(io.ops || {})) { const o = ops[nr] || (ops[nr] = { n: 0, ms: 0 }); o.n += e.n; o.ms += e.pre + e.wait + e.post; }
    for (const [nr, e] of Object.entries((io.host && io.host.ops) || {})) { const o = hops[nr] || (hops[nr] = { n: 0, ms: 0 }); o.n += e.n; o.ms += e.req; }
  }
  const g = {}, tot = { n: 0, ms: 0 };
  for (const o of Object.values(ops)) { tot.n += o.n; tot.ms += o.ms; }
  for (const [k, nrs] of Object.entries(GROUPS)) { g[k] = { n: 0, ms: 0, guest: 0 }; for (const nr of nrs) { if (ops[nr]) { g[k].n += ops[nr].n; g[k].ms += ops[nr].ms; } if (hops[nr]) g[k].guest += hops[nr].ms; } }
  const top = Object.entries(ops).sort((p, q) => q[1].ms - p[1].ms).slice(0, 4).map(([nr, o]) => ({ nr, name: NAMES[nr] || 'nr' + nr, n: o.n, ms: o.ms }));
  return { ...r, g, tot, top, wasm: tot.n > 0 };
};

const res = [];
const setup = await must('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add coreutils findutils git python3 2>&1 | grep -E "^(OK|ERROR)|rror"', 600000);
res.push([/OK/.test(setup.out), 'apk add coreutils findutils git python3']);
// warm up: compile each program once (module compile is a one-time cost, not metadata)
await must('find /etc -maxdepth 0; coreutils ls /etc > /dev/null; git --version');
await settle();
const empty = await sh('true'), floor = empty.ms;
console.log(`empty exec ${floor.toFixed(0)} ms`);

const rows = [], places = ['/root', '/tmp'];
const make = (B) => `rm -rf ${B}/tree; mkdir -p ${B}/tree && cd ${B}/tree && d=0; while [ $d -lt ${DIRS} ]; do mkdir d$d; i=0; while [ $i -lt ${PER} ]; do echo $i > d$d/f$i; i=$((i+1)); done; d=$((d+1)); done; find . -type f | busybox wc -l`;
for (const B of places) {
  const mk = await must(make(B), 600000);
  const n = parseInt(mk.out.split('\n').pop(), 10);
  res.push([n === FILES, `${B}: tree of ${FILES} files (found ${n}), created in ${mk.ms.toFixed(0)} ms`]);
  if (n !== FILES) continue;
  const T = `cd ${B}/tree && `, D = '> /dev/null';
  const cases = [
    ['find -type f | wc', 'busybox', T + 'busybox find . -type f | busybox wc -l'],
    ['find -type f | wc', 'wasm', T + '/usr/local/bin/find . -type f | busybox wc -l'],
    ['ls -l d* (200 folders)', 'busybox', T + `busybox ls -l d* ${D}`],
    ['ls -l d* (200 folders)', 'wasm', T + `coreutils ls -l d* ${D}`],
    ['ls -lR', 'busybox', T + `busybox ls -lR . ${D}`],
    ['ls -lR', 'wasm', T + `coreutils ls -lR . ${D}`], // 0.8.0 stops at the first subfolder ("not listing already-listed directory"): a finding, not a test failure
    ['du -s', 'busybox', T + 'busybox du -s .'], // no `coreutils du` in the catalog build (unknown program): BusyBox only
  ];
  for (const [name, impl, cmd] of cases) {
    const x = await meas(cmd);
    const row = { B, name, impl, ms: Math.max(0.1, x.ms - floor), code: x.code, g: x.g, tot: x.tot, top: x.top, out: x.out.split('\n').pop() };
    rows.push(row);
    console.log(`${B} ${name} ${impl}: exit ${x.code} ${x.ms.toFixed(0)} ms, bridge calls ${x.tot.n}, ${JSON.stringify(x.g)}; ${row.out}`);
  }
  // git (WebAssembly only): status with every file untracked, add + commit, then status of a clean tree (twice: the first run may refresh the index)
  const G = T + 'git ';
  const gi = await must(T + 'git init -q . && git config --global user.email t@t && git config --global user.name t && git config --global --add safe.directory "*" && git config --global core.pager cat && echo ok');
  if (/ok$/.test(gi.out)) {
    const gcases = [['git status (all untracked)', G + 'status --porcelain | busybox wc -l', 240000], ['git add -A + commit', G + 'add -A && git commit -q -m x && echo done', 280000],
      ['git status (clean) run 1', G + 'status --porcelain | busybox wc -l', 240000], ['git status (clean) run 2', G + 'status --porcelain | busybox wc -l', 240000]];
    for (const [name, cmd, to] of gcases) {
      const x = await meas(cmd, to);
      rows.push({ B, name, impl: 'wasm', ms: Math.max(0.1, x.ms - floor), code: x.code, g: x.g, tot: x.tot, top: x.top, out: x.out.split('\n').pop() });
      console.log(`${B} ${name}: exit ${x.code} ${x.ms.toFixed(0)} ms, bridge calls ${x.tot.n}, ${JSON.stringify(x.g)}; ${x.out.split('\n').pop()}`);
      if (x.code !== 0) break;
    }
  } else res.push([false, `${B}: git init failed: ${gi.out.slice(-120)}`]);
}

// ---- STAT-MANY-FIX: the stat of a listed folder's entries comes in batches (stub nr 1000) and answers the next newfstatat of the program.
// "before" = INK_NOSTATCACHE=1 (same build, cache off), "after" = default; 3 reps each, median; correctness checks run with the cache on.
const sf = { off: { git: [], ls: [] }, on: { git: [], ls: [] } };
for (let rep = 0; rep < 3; rep++) for (const m of ['off', 'on']) {
  const E = m === 'off' ? 'INK_NOSTATCACHE=1 ' : '';
  const g1 = await meas(`cd /root/tree && ${E}git status --porcelain | busybox wc -l`, 240000);
  sf[m].git.push({ ms: Math.max(0.1, g1.ms - floor), nstat: g1.g.nstat.n, batch: g1.g.batch.n, calls: g1.tot.n, ok: g1.code === 0 && g1.out.split('\n').pop() === '0' });
  const l1 = await meas(`cd /root/tree && ${E}coreutils ls -l d* > /dev/null`);
  sf[m].ls.push({ ms: Math.max(0.1, l1.ms - floor), nstat: l1.g.nstat.n, batch: l1.g.batch.n, calls: l1.tot.n, ok: l1.code === 0 });
}
const smed = (a, k) => a.map((r) => r[k]).sort((p, q) => p - q)[a.length >> 1];
for (const k of ['git', 'ls']) res.push([sf.off[k].every((r) => r.ok) && sf.on[k].every((r) => r.ok), `${k === 'git' ? 'git status (clean) prints no change' : 'coreutils ls -l d* exits 0'} with and without the stat cache`]);
// correctness, cache on
const lsA = await sh("cd /root/tree && for d in d1 d2 d3 d4; do busybox ls -l $d | awk 'NF>=9{print $5,$9}'; done | busybox md5sum; for d in d1 d2 d3 d4; do coreutils ls -l $d | awk 'NF>=9{print $5,$9}'; done | busybox md5sum");
{ const [a, b] = lsA.out.split('\n').map((l) => l.split(' ')[0]); res.push([!!a && a === b, `ls -l names + sizes of d1..d4 identical to BusyBox (${(a || '?').slice(0, 8)} / ${(b || '?').slice(0, 8)})`]); }
const gm = await sh("cd /root/tree && echo more >> d3/f7 && git status --porcelain; echo 7 > d3/f7; rm d4/f9; git status --porcelain; echo 9 > d4/f9; git status --porcelain | busybox wc -l");
res.push([/^ M d3\/f7\n D d4\/f9\n0$/.test(gm.out), `git status after editing one file / deleting one: ${gm.out.replace(/\n/g, ' | ')}`]);
await sh("cat > /tmp/stat-fix.py <<'EOF'\nimport os\nd='/root/tree/d5'\nnames=sorted(os.listdir(d))\nsz=[os.lstat(d+'/'+n).st_size for n in names]\nr=[]\nwith open(d+'/f1','a') as f:\n    f.write('x'*1000); f.flush()\n    r.append(os.lstat(d+'/f1').st_size==sz[names.index('f1')]+1000)\nnames=sorted(os.listdir(d)); [os.lstat(d+'/'+n) for n in names]\nos.truncate(d+'/f1', 3); r.append(os.lstat(d+'/f1').st_size==3)\nnames=sorted(os.listdir(d)); [os.lstat(d+'/'+n) for n in names]\nos.rename(d+'/f2', d+'/f2b'); r.append(not os.path.exists(d+'/f2') and os.lstat(d+'/f2b').st_size==sz[names.index('f2')])\nos.rename(d+'/f2b', d+'/f2')\nnames=sorted(os.listdir(d)); [os.lstat(d+'/'+n) for n in names]\nos.remove(d+'/f3'); r.append(not os.path.exists(d+'/f3'))\nwith open(d+'/f3','w') as f: f.write('3\\n')\nos.symlink('f4', d+'/ln')\nnames=sorted(os.listdir(d)); [os.lstat(d+'/'+n) for n in names]\nimport stat\nr.append(stat.S_ISLNK(os.lstat(d+'/ln').st_mode) and stat.S_ISREG(os.stat(d+'/ln').st_mode) and os.stat(d+'/ln').st_size==os.lstat(d+'/f4').st_size)\nos.remove(d+'/ln')\nwith open(d+'/f1','w') as f: f.write('1\\n')\nprint('PYSTAT', ''.join('1' if x else '0' for x in r))\nEOF");
const py = await meas('cd /root && python3 /tmp/stat-fix.py 2>&1 | tail -3');
res.push([/PYSTAT 11111$/.test(py.out), `python3 in one program: stat after append/truncate/rename/remove/symlink is current (${py.out.split('\n').pop().slice(-60)}); batch calls ${py.g.batch.n}, newfstatat ${py.g.nstat.n}`]);
res.push([py.g.batch.n > 0, `the python run used the stat batch (${py.g.batch.n} calls)`]);
const gOff = smed(sf.off.git, 'ms'), gOn = smed(sf.on.git, 'ms'), lOff = smed(sf.off.ls, 'ms'), lOn = smed(sf.on.ls, 'ms');
const sfGain = (1 - gOn / gOff) * 100;
res.push([sfGain >= 25, `GATE: git status (clean, ${FILES} files) ${gOff.toFixed(0)} ms -> ${gOn.toFixed(0)} ms (${sfGain.toFixed(0)}% less; needs >= 25%)`]);
const statFix = `STAT-MANY-FIX [CI-Node] median of 3: git status clean ${gOff.toFixed(0)} -> ${gOn.toFixed(0)} ms (newfstatat ${smed(sf.off.git, 'nstat')} -> ${smed(sf.on.git, 'nstat')}, batch calls ${smed(sf.on.git, 'batch')}, bridge calls ${smed(sf.off.git, 'calls')} -> ${smed(sf.on.git, 'calls')}); ls -l d* ${lOff.toFixed(0)} -> ${lOn.toFixed(0)} ms (${((1 - lOn / lOff) * 100).toFixed(0)}% less; newfstatat ${smed(sf.off.ls, 'nstat')} -> ${smed(sf.on.ls, 'nstat')}, batch calls ${smed(sf.on.ls, 'batch')})`;

// ---- PIPE-WRITE: small writes to a pipe are gathered (<= 64 KiB, flushed before any other call, at the end and after 8 ms): find | wc before (INK_NOPIPEGATHER=1) and after, plus correctness
const pw = { off: [], on: [] }, FD = (pre) => `cd /root/tree && ${pre}/usr/local/bin/find d* -type f | busybox wc -l`; // d*: not the .git folder the git cases left
for (let rep = 0; rep < 3; rep++) for (const m of ['off', 'on']) {
  const x = await meas(FD(m === 'off' ? 'INK_NOPIPEGATHER=1 ' : ''));
  pw[m].push({ ms: Math.max(0.1, x.ms - floor), writes: x.g.write.n, calls: x.tot.n, ok: x.out.split('\n').pop() === String(FILES) });
}
const med = (a, k) => a.map((r) => r[k]).sort((p, q) => p - q)[a.length >> 1];
const pwOff = med(pw.off, 'ms'), pwOn = med(pw.on, 'ms');
res.push([pw.off.every((r) => r.ok) && pw.on.every((r) => r.ok), `find | wc counts ${FILES} lines with and without the pipe gather`]);
const cor = async (name, cmd, test) => { const x = await sh('timeout 120 sh -c \'' + cmd + '\'', 150000); const ok = test(x.out); res.push([ok, `${name} -> ${x.out.slice(-80).replace(/\n/g, ' | ')}`]); };
await cor('seq 1 100000 | wc -l', 'coreutils seq 1 100000 | busybox wc -l', (o) => o === '100000');
await cor('yes | head -n1 ends', 'coreutils yes | busybox head -n1; echo end', (o) => /^y\s+end$/.test(o));
await cor('stdout + stderr to one pipe keep order (same as without gather)', 'a=$(INK_NOPIPEGATHER=1 /usr/local/bin/find /root/tree/d0 /nonexistent /root/tree/d1 2>&1 | busybox grep -n nonexistent | busybox cut -d: -f1); b=$(/usr/local/bin/find /root/tree/d0 /nonexistent /root/tree/d1 2>&1 | busybox grep -n nonexistent | busybox cut -d: -f1); echo "$a/$b"', (o) => /^(\d+)\/\1$/.test(o));
await cor('write then wait for the reader (no deadlock)', 'rm -f /tmp/pp; mkfifo /tmp/pp; (echo one; busybox head -n1 /tmp/pp > /dev/null) | coreutils tee /tmp/pp > /dev/null; echo rc=$?', (o) => o === 'rc=0');
const gain = (1 - pwOn / pwOff) * 100;
res.push([gain >= 20, `GATE: find | wc ${pwOff.toFixed(0)} ms -> ${pwOn.toFixed(0)} ms (${gain.toFixed(0)}% less; needs >= 20%)`]);

// ---- SUMMARY
const f0 = (v) => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
const out = ['=== SUMMARY ===', ...res.map(([ok, t]) => `${ok ? 'OK  ' : 'FAIL'} ${t}`)];
out.push(`[CI-Node] ${FILES} files in ${DIRS} folders, 1 rep, ms minus an empty exec (${floor.toFixed(0)} ms); calls = bridge calls of the WebAssembly program (stat / getdents / open+close), ms/call = worker-side stat call incl. guest round trip`);
let fails = res.filter((r) => !r[0]).length;
for (const r of rows) {
  const s = r.g.stat, d = r.g.getdents;
  const bridge = r.tot.n ? ` | calls stat ${s.n} getdents ${d.n} open+close ${r.g.open.n + r.g.close.n} (total ${r.tot.n}); stat ${s.n ? f0((s.ms / s.n) * 1000) : 'n/a'} us/call = ${f0(s.ms)} ms, getdents ${d.n ? f0((d.ms / d.n) * 1000) : 'n/a'} us/call = ${f0(d.ms)} ms; bridge total ${f0(r.tot.ms)} ms = ${((100 * r.tot.ms) / r.ms).toFixed(0)}% (${(r.tot.n / FILES).toFixed(2)} calls/file, ${f0((r.tot.ms / r.tot.n) * 1000)} us/call); top: ${r.top.map((t) => `${t.name} ${t.n} ${f0(t.ms)} ms`).join(', ')}` : ' | native (no bridge)';
  const known = r.name === 'ls -lR' && r.impl === 'wasm'; // exit 2, see above
  out.push(`${r.code === 0 ? 'OK  ' : known ? 'FIND' : 'FAIL'} ${r.B} ${r.name} ${r.impl}: ${f0(r.ms)} ms = ${f0((r.ms * 1000) / FILES)} us/file${bridge}${r.code !== 0 ? ` | exit ${r.code}: ${r.out.slice(0, 90)}` : ''}`);
  if (r.code !== 0 && !known) fails++;
}
// verdict: WebAssembly vs BusyBox on the same command, and how much of the WebAssembly time is stat calls
const ratios = [];
for (const B of places) for (const name of ['find -type f | wc', 'ls -l d* (200 folders)']) {
  const b = rows.find((r) => r.B === B && r.name === name && r.impl === 'busybox'), w = rows.find((r) => r.B === B && r.name === name && r.impl === 'wasm');
  if (b && w && b.code === 0 && w.code === 0) ratios.push({ B, name, b, w, x: w.ms / b.ms });
}
for (const q of ratios) out.push(`RATIO ${q.B} ${q.name}: WASM ${f0(q.w.ms)} ms / BusyBox ${f0(q.b.ms)} ms = ${q.x.toFixed(1)}x`);
const gitRows = rows.filter((r) => r.name.startsWith('git status') && r.code === 0);
for (const g of gitRows) out.push(`GIT ${g.B} ${g.name}: ${f0(g.ms)} ms (native git on a fast disk: ~20-60 ms for 10k files, guess, not measured)`);
const worst = ratios.slice().sort((p, q) => q.x - p.x)[0];
const META = ['stat', 'fstat', 'lstat', 'newfstatat', 'statx', 'getdents64', 'openat', 'close', 'access', 'faccessat', 'readlink', 'fcntl', 'lseek'];
if (!worst || rows.length === 0) { out.push('RECOMMEND: no result (the test did not finish)'); fails++; }
else {
  const w = worst.w, t0 = w.top[0], gs = rows.find((r) => r.B === '/root' && r.name === 'git status (clean) run 2' && r.code === 0);
  const sMeta = (r) => r.g.stat.ms + r.g.getdents.ms + r.g.open.ms + r.g.close.ms;
  const gitLine = gs ? `git status of the clean tree: ${f0(gs.ms)} ms for ${FILES} files, stat+getdents+open ${((100 * sMeta(gs)) / gs.ms).toFixed(0)}% (${gs.g.stat.n} stat calls at ${f0((gs.g.stat.ms / gs.g.stat.n) * 1000)} us); a prefetch of stat in the getdents answer (batch 32) would save ~${f0(gs.g.stat.ms * (1 - 1 / 32))} ms of it` : 'git status: no result';
  if (worst.x >= 3 && t0 && META.includes(t0.name)) {
    const est = Math.min(70, (100 * (t0.ms * (1 - 1 / 32))) / w.ms);
    out.push(`RECOMMEND: metadata IS a bottleneck: worst case ${worst.name} on ${worst.B} is ${worst.x.toFixed(1)}x BusyBox (${f0(w.ms)} ms, ${w.tot.n} bridge calls); biggest call kind = ${t0.name} ${t0.n} calls ${f0(t0.ms)} ms (${((100 * t0.ms) / w.ms).toFixed(0)}%); top fix = batch it in the host (readdir + stat of every entry in one answer, batch 32, cache); est. gain ${est.toFixed(0)}-${Math.min(80, Math.round(est * 1.4))}% of that command; queue item STAT-MANY-FIX, 2 pts. ${gitLine}`);
  } else if (worst.x >= 3) {
    out.push(`RECOMMEND: metadata is NOT the bottleneck: ${worst.name} is ${worst.x.toFixed(1)}x BusyBox on ${worst.B} (${f0(w.ms)} ms) but the biggest call kind is ${t0 ? `${t0.name} ${t0.n} calls ${f0(t0.ms)} ms (${((100 * t0.ms) / w.ms).toFixed(0)}%)` : 'n/a'}, not a metadata call (stat+getdents+open+close ${f0(sMeta(w))} ms = ${((100 * sMeta(w)) / w.ms).toFixed(0)}%); the fix is BRIDGE-IO-FIX (coalesce small writes), not STAT-MANY. ${gitLine}; close STAT-MANY unless the owner wants git status faster`);
  } else out.push(`RECOMMEND: metadata is NOT a bottleneck: worst WASM/BusyBox ratio ${worst.x.toFixed(1)}x (${worst.name} on ${worst.B}, ${f0(w.ms)} ms, stat+getdents+open+close ${f0(sMeta(w))} ms = ${((100 * sMeta(w)) / w.ms).toFixed(0)}%). ${gitLine}; close STAT-MANY (no fix item)`);
}
out.push(statFix);
out.push(`PIPE-WRITE [CI-Node] find | wc (${FILES} files, median of 3): before ${pwOff.toFixed(0)} ms, ${med(pw.off, 'writes')} write calls, ${med(pw.off, 'calls')} bridge calls; after ${pwOn.toFixed(0)} ms, ${med(pw.on, 'writes')} write calls, ${med(pw.on, 'calls')} bridge calls`);
const text = out.join('\n');
console.log(text);
writeFileSync('stat-many-summary.txt', text + '\n');
host.close();
process.exit(fails ? 1 : 0);
