// Item DISK1 (measure only): the honest disk speed behind the published "swap 241-261 MB/s", which a reviewer said is mostly zram.
//   A. /data (the home disk; an SDK disk in IndexedDB, NOT OPFS): urandom made once in /tmp, then written with dd conv=fsync (4 x 64 MB),
//      once without fsync + sync, and read back after drop_caches. Incompressible data.
//   B. swap with INCOMPRESSIBLE data (os.urandom block, so zram cannot shrink it) and zram swapped off: only the OPFS swap disk (I2);
//      then the same size with COMPRESSIBLE data and zram on (C, the S3 scenario: zram-assisted); then incompressible with zram on (I1).
//   MB/s = pswpout+pswpin from /proc/vmstat over the run (the program's own clock for the touch speed). Peak PSS = all browser processes.
// Based on tests/s3-swap.mjs (same harness, guest RAM S3_MEM, default 256).
// Item PEAK1: a host-side sampler every 500 ms (no page calls) splits the PSS like tests/mem1-page-memory.mjs (web process by mapping kind:
//   guest wasm Memory = anonymous reservations >= 256 MB virtual, code = anonymous executable, other anon = JS heap + malloc, files; plus the
//   net and ui processes), per phase (a run's phase includes the 8 s after it, where DISK1 saw the PSS still rising), and the SDK block
//   counters from the kernel Worker (vm.stats().block, posted every 500 ms). Q='&mem=192' etc. adds query switches (variants, VARIANT names it).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const S3MEM = process.env.S3_MEM ?? '256'; // item F4: WebKit default guest RAM; PEAK1: S3_MEM='' = no ?mem=, the page's own default (192 in WebKit)
const Q = process.env.Q || '', VAR = process.env.VARIANT || 'default';
const pw = await import(process.env.PW || 'playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8132);
const BASE = 'http://localhost:8132/index.html';
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
function classOf(args) {
  if (/^(bwrap|xdg-dbus-proxy|Xvfb|xvfb)/.test(args)) return null;
  if (WK) { if (/WebProcess/.test(args)) return 'web'; if (/NetworkProcess/.test(args)) return 'net'; if (/GPUProcess/.test(args)) return 'gpu'; return 'ui'; }
  const t = /--type=([\w-]+)/.exec(args);
  if (!t) return 'ui';
  if (t[1] === 'renderer') return 'web';
  if (t[1] === 'gpu-process') return 'gpu';
  if (t[1] === 'utility' && /network/i.test(args)) return 'net';
  return 'other';
}
// item PEAK1: PSS by process class (smaps_rollup) + the web process(es) by mapping kind (smaps), as tests/mem1-page-memory.mjs
function sample() {
  const o = { ui: 0, web: 0, net: 0, gpu: 0, other: 0, total: 0, big: 0, code: 0, anon: 0, file: 0, shm: 0 };
  const pids = [];
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[2]) || /\bnode\b/.test(m[2])) continue;
      const c = classOf(m[2]);
      if (!c) continue;
      let r = '';
      try { r = fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8'); } catch (e) { continue; }
      const kb = +(/^Pss:\s+(\d+)/m.exec(r) || [0, 0])[1], sh = +(/^Pss_Shmem:\s+(\d+)/m.exec(r) || [0, 0])[1];
      o[c] += kb / 1024; o.total += kb / 1024; o.shm += sh / 1024;
      if (c === 'web') pids.push(m[1]);
    }
  } catch (e) {}
  for (const pid of pids) {
    try {
      let cur = null;
      const flush = () => {
        if (!cur) return; const mb = cur.pss / 1024;
        if (cur.anon && cur.size >= 256 * 1048576) o.big += mb;
        else if (cur.anon && /x/.test(cur.perm)) o.code += mb;
        else if (cur.anon) o.anon += mb;
        else o.file += mb;
      };
      for (const ln of fs.readFileSync('/proc/' + pid + '/smaps', 'utf8').split('\n')) {
        const h = /^([0-9a-f]+)-([0-9a-f]+)\s+(\S+)\s+\S+\s+\S+\s+(\d+)\s*(.*)$/.exec(ln);
        if (h) { flush(); cur = { size: Number(BigInt('0x' + h[2]) - BigInt('0x' + h[1])), perm: h[3], anon: h[4] === '0' && !/^\//.test(h[5]), pss: 0 }; continue; }
        const p = /^Pss:\s+(\d+)/.exec(ln); if (p && cur) cur.pss = +p[1];
      }
      flush();
    } catch (e) {}
  }
  for (const k of Object.keys(o)) o[k] = Math.round(o[k]);
  return o;
}
const pss = () => sample().total;
// the sampler: per phase the first sample and the sample with the highest total
const PH = {}; let phase = 'boot';
const setPhase = (n) => { phase = n; };
const bd = (s) => s ? `${s.total} (guest wasm ${s.big}, code ${s.code}, other anon ${s.anon}, files ${s.file}; net ${s.net}, ui ${s.ui}, shmem ${s.shm})` : 'n/a';
const sampler = setInterval(() => {
  try { const s = sample(); s.t = Math.round((Date.now() - T0) / 100) / 10; const r = (PH[phase] = PH[phase] || { first: s, peak: s, n: 0 }); r.n++; if (s.total > r.peak.total) r.peak = s; r.last = s; } catch (e) {}
}, 500);
const PY = (mb, inc) => inc ? [
  'import mmap,time,os',
  `n=${mb}<<20`,
  'b=os.urandom(1<<20)',
  't=time.time()',
  'm=mmap.mmap(-1,n)',
  'for i in range(0,n,1<<20): m[i:i+(1<<20)]=b',
  's=0',
  'for i in range(0,n,1<<20): s+=(m[i]==b[0])',
  'print("S3R touched",n>>20,"MB in",round(time.time()-t,1),"s, check",s==(n>>20))',
] : [
  'import mmap,time,sys',
  `n=${mb}<<20`,
  't=time.time()',
  'm=mmap.mmap(-1,n)',
  'for i in range(0,n,4096): m[i]=1',
  's=0',
  'for i in range(0,n,1<<20): s+=m[i]',
  'print("S3R touched",n>>20,"MB in",round(time.time()-t,1),"s, check",s==(n>>20))',
];

// a persistent profile (OPFS needs one in Playwright WebKit)
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'd1-')), { viewport: { width: 1400, height: 900 } });
const ver = ctx.browser() ? ctx.browser().version() : (WK ? 'webkit' : 'chromium');
const p = ctx.pages()[0] || await ctx.newPage();
p.on('pageerror', (e) => say('[page error] ' + e.message));
p.on('crash', () => { err += 'page crashed; '; say('[page crash]'); });
p.on('worker', (wk) => say('[worker] ' + wk.url().slice(0, 80)));
p.on('console', (m) => { const t = m.text(); if (/\[host\]|inksoc-uk-setup|swap/i.test(t)) say('[console] ' + t.slice(0, 300)); });
const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
let seq = 0;
const sh = async (cmd, ms = 60000) => {
  const id = ++seq; await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `${cmd}; echo S3E${id}$((1+1))\r`);
  const s = await until(new RegExp(`^S3E${id}2\\s*$`, 'm'), ms);
  return s == null ? '' : s.slice(0, s.search(new RegExp(`^S3E${id}2`, 'm'))).replace(/\s+/g, ' ');
};
const val = (s, k) => { const m = new RegExp(k + '=(\\d+)').exec(s); return m ? +m[1] : null; };
const R = {}; let err = '';
// a watchdog: the SUMMARY is written even when the browser hangs (the workflow's timeout would kill it silently)
const dog = setTimeout(() => { err += 'watchdog: no end after 30 min; '; say('WATCHDOG'); finish(); }, 30 * 60000);
const vm = async () => sh('echo PO=$(awk \'/^pswpout/ {print $2}\' /proc/vmstat) PI=$(awk \'/^pswpin/ {print $2}\' /proc/vmstat) SU=$(awk \'/^SwapTotal/ {t=$2} /^SwapFree/ {f=$2} END {print int((t-f)/1024)}\' /proc/meminfo) ZU=$(awk \'{print int($3/1048576)}\' /sys/block/zram0/mm_stat 2>/dev/null || echo 0)');
// item PEAK1: the SDK block counters of the kernel Worker (all disks: /data in IndexedDB + the OPFS swap disk)
const blk = () => lim(p.evaluate(() => { try { const s = window.__uk && __uk.vm && __uk.vm.stats && __uk.vm.stats(); return s && s.block ? { ...s.block } : null; } catch (e) { return null; } }), 10000, 'stats').catch(() => null);
const bdelta = (a, b) => a && b ? `rd ${Math.round((b.bytesRead - a.bytesRead) / 1048576)} MB / wr ${Math.round((b.bytesWritten - a.bytesWritten) / 1048576)} MB in ${b.writes - a.writes} writes, ${b.async - a.async} async (copied)` : 'n/a';
async function run(key, mb, cap, inc) {
  const r = (R[key] = { mb, inc: !!inc });
  setPhase(key + '-pre');
  const v0 = await vm(), b0 = await blk();
  await p.waitForTimeout(3000);
  r.pss0 = pss();
  await sh("printf '%s\\n' " + PY(mb, inc).map((l) => "'" + l + "'").join(' ') + ' > /tmp/t.py; echo wrote', 30000);
  await p.evaluate(() => term.clear());
  setPhase(key);
  await p.evaluate((t) => send(t), `( timeout ${Math.round(cap / 1000)} python3 /tmp/t.py > /tmp/t.out 2>&1; echo "S3D|$?|" ) & echo started\r`);
  const t1 = Date.now(); let peak = r.pss0, done = null;
  for (;;) {
    const m = /S3D\|(\d+)\|/.exec(await text());
    peak = Math.max(peak, pss());
    if (m) { done = +m[1]; break; }
    if (Date.now() - t1 > cap + 60000) break;
    await p.waitForTimeout(2000);
  }
  r.ms = Date.now() - t1; r.rc = done;
  await p.waitForTimeout(8000); // DISK1: the PSS kept rising after the program ended (I2 peak 1003, then 1043 before C)
  const out = await sh('echo OK=$(grep -c "check True" /tmp/t.out); tail -c 200 /tmp/t.out', 60000);
  const v1 = await vm(), b1 = await blk();
  r.blk = bdelta(b0, b1); r.swapUsed = val(v1, 'SU'); r.zram = val(v1, 'ZU');
  r.peak = Math.max(peak, PH[key] ? PH[key].peak.total : 0); r.pk = PH[key] ? PH[key].peak : null; r.first = PH[key] ? PH[key].first : null;
  r.ok = done === 0 && val(out, 'OK') === 1;
  r.out = out.slice(-160);
  r.outMB = Math.round(((val(v1, 'PO') || 0) - (val(v0, 'PO') || 0)) * 4 / 1024);
  r.inMB = Math.round(((val(v1, 'PI') || 0) - (val(v0, 'PI') || 0)) * 4 / 1024);
  r.perGB = r.outMB > 0 ? Math.round((r.peak - r.pss0) / (r.outMB / 1024)) : null;
  r.mbs = r.ms > 0 ? Math.round((r.outMB + r.inMB) / (r.ms / 1000)) : null;
  const py = /touched \d+ MB in ([\d.]+) s/.exec(out); r.pyS = py ? +py[1] : null; // the program's own clock
  r.touch = r.pyS ? +(mb / Math.max(0.1, r.pyS)).toFixed(1) : null; // MB touched per second
  say(`[${TAG}] ${key}: ${JSON.stringify(r)}`);
  return r;
}
const cs = () => sh("awk '{print int($1*100)}' /proc/uptime", 30000).then((s) => +(/(\d+)\s*$/.exec(s) || [0, 0])[1]);
let memTotal = 0;
const A = {}; let boot = 0, idle = 0, mm = '', st = '', info = '', notes = [];
let sizeMB = 0;
try {
  const t0 = Date.now();
  await lim(p.goto(BASE + '?engine=unkernel' + (S3MEM ? '&mem=' + S3MEM : '') + Q), 60000, 'load');
  await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  boot = Date.now() - t0;
  for (let i = 0; i < 20 && !/swap on|no swap/.test(st); i++) { st = await sh('cat /run/inksoc-swap /run/inksoc-zram 2>/dev/null; echo .', 30000); if (!/swap on|no swap/.test(st)) await p.waitForTimeout(3000); }
  info = await p.evaluate(() => JSON.stringify((window.__uk || {}).swap || {}));
  say(`[${TAG}] boot ${boot} ms; ${st.slice(-200)}; ${info}`);
  const sw = JSON.parse(info || '{}');
  // ---- A: /data (IndexedDB SDK disk), incompressible file, batched fsync
  setPhase('A'); const bA = await blk();
  await sh('rm -rf /data/d1; mkdir -p /data/d1; head -c 67108864 /dev/urandom > /tmp/r64; echo AV=$(df -m /data | awk \'NR==2 {print $4}\')', 120000).then((s) => { A.avail = val(s, 'AV'); });
  const n = Math.max(1, Math.min(8, Math.floor((A.avail || 600) / 64) - 1));
  A.mb = n * 64; A.pss0 = pss(); let peak = A.pss0;
  let t = await cs();
  await sh(`for i in $(seq 1 ${n}); do dd if=/tmp/r64 of=/data/d1/f$i bs=1M count=64 conv=fsync 2>/dev/null; done; echo done`, 900000);
  A.wMs = (await cs() - t) * 10; peak = Math.max(peak, pss());
  t = await cs();
  await sh('dd if=/tmp/r64 of=/data/d1/nf bs=1M count=64 2>/dev/null; sync; echo done', 300000);
  A.nMs = (await cs() - t) * 10; peak = Math.max(peak, pss());
  await sh("sudo -n sh -c 'echo 3 > /proc/sys/vm/drop_caches' 2>/dev/null || echo 3 > /proc/sys/vm/drop_caches; echo dropped", 60000);
  t = await cs();
  await sh('cat /data/d1/f* > /dev/null; echo done', 900000);
  A.rMs = (await cs() - t) * 10; peak = Math.max(peak, pss()); A.peak = peak;
  A.w = Math.round(A.mb / (A.wMs / 1000)); A.nw = Math.round(64 / (A.nMs / 1000)); A.r = Math.round(A.mb / (A.rMs / 1000));
  say(`[${TAG}] A /data: ${JSON.stringify(A)}`);
  await sh('rm -rf /data/d1 /tmp/r64; sync; echo cleaned', 120000);
  A.blk = bdelta(bA, await blk());
  setPhase('apk'); const bP = await blk();
  // ---- B: swap
  const apk = (await sh('for i in $(seq 1 18); do apk add --native python3 > /tmp/apk.log 2>&1 && break; sleep 10; done; tail -n 1 /tmp/apk.log; echo PY=$(command -v python3 >/dev/null && echo 1 || echo 0)', 600000)).slice(-160);
  if (!/PY=1/.test(apk)) throw new Error('python3 not installed: ' + apk);
  notes.push('apk add python3: ' + bdelta(bP, await blk()));
  setPhase('idle');
  await p.waitForTimeout(10000); idle = pss();
  const av = await sh('echo MA=$(awk \'/^MemAvailable/ {print $2}\' /proc/meminfo) MT=$(awk \'/^MemTotal/ {print int($2/1024)}\' /proc/meminfo)');
  memTotal = val(av, 'MT');
  sizeMB = Math.round((val(av, 'MA') || 0) / 1024 + Math.min(400, (sw.mb || 400) * 0.7));
  say(`[${TAG}] idle PSS ${idle} MB; swap test size ${sizeMB} MB (swap disk ${sw.mb} MB)`);
  // I2: incompressible, zram off -> only the OPFS swap disk
  await sh("awk '/^\\/dev\\/zram/ {print $1, $5}' /proc/swaps > /tmp/zr.lst; cat /tmp/zr.lst; sudo -n swapoff /dev/zram0; echo off", 300000);
  await run('I2', sizeMB, 900000, true);
  await sh('while read d pr; do sudo -n swapon -p ${pr:-100} $d; done < /tmp/zr.lst; echo on', 120000);
  await run('C', sizeMB, 900000, false); // compressible + zram: the S3 scenario (zram-assisted)
  await run('I1', sizeMB, 900000, true); // incompressible + zram
  setPhase('end');
  mm = await sh('echo MM $(cat /sys/block/zram0/mm_stat 2>/dev/null); dmesg 2>/dev/null | grep -iE "oom|killed process" | tail -n 2');
} catch (e) { err = String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
clearTimeout(dog);
await ctx.close().catch(() => {});
finish();
function finish() {
  const f = (r) => r ? `rc ${r.rc} ${r.ok ? 'OK' : 'FAIL'}, ${r.mb} MB, out ${r.outMB} / in ${r.inMB} MB, ${r.mbs} MB/s swapped, touch ${r.touch} MB/s, PSS ${r.pss0} -> peak ${r.peak} MB; peak ${bd(r.pk)}; blk ${r.blk}` : 'not run';
  clearInterval(sampler);
  const all = Object.entries(PH).sort((a, b) => b[1].peak.total - a[1].peak.total);
  const peak = all.length ? all[0][1].peak.total : 0;
  const ph = (k) => PH[k] ? `${PH[k].first.total}->${PH[k].peak.total}` : '-';
  const pass = !!(A.w && R.I2 && R.I2.ok && peak && peak < 1000);
  const sum = [
    `[${TAG}] ${pass ? 'OK' : 'FAIL'} DISK1 variant ${VAR} (${Q || 'no extra switch'}) guest RAM ${S3MEM || 'page default'} MB (${ver}), guest MemTotal ${memTotal} MB; boot ${boot} ms; idle PSS ${idle} MB`,
    `[${TAG}] PSS by phase first->peak MB: boot ${ph('boot')}, A ${ph('A')}, apk ${ph('apk')}, idle ${ph('idle')}, I2 ${ph('I2-pre')}|${ph('I2')}, C ${ph('C-pre')}|${ph('C')}, I1 ${ph('I1-pre')}|${ph('I1')}`,
    `[${TAG}] peak phase ${all.length ? all[0][0] : '-'} at ${all.length ? all[0][1].peak.t : 0} s: ${bd(all.length && all[0][1].peak)}; idle first ${bd(PH.idle && PH.idle.first)}`,
    `[${TAG}] ${notes.join('; ').slice(0, 300)}`,
    `[${TAG}] A /data (IndexedDB SDK disk, incompressible file, ${A.mb} MB): write batched fsync ${A.w} MB/s, 64 MB no fsync+sync ${A.nw} MB/s, read back after drop_caches ${A.r} MB/s; blk ${A.blk}`,
    `[${TAG}] B swap disk (OPFS, incompressible, zram OFF) I2: ${f(R.I2)}`,
    `[${TAG}] B compressible + zram on (C, zram-assisted, the old 241-261 style): ${f(R.C)}`,
    `[${TAG}] B incompressible + zram on (I1): ${f(R.I1)}`,
    `[${TAG}] ${peak && peak < 1000 ? 'OK' : 'FAIL'} page peak PSS < 1000 MB: ${peak} MB`,
    `[${TAG}] zram mm_stat: ${mm.slice(Math.max(0, mm.lastIndexOf('MM '))).slice(0, 160)}`,
    ...(err ? [`[${TAG}] ERROR: ${err.slice(0, 300)}`] : []),
  ].join('\n');
  fs.writeFileSync('disk1-summary.txt', sum + '\n');
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(pass ? 0 : 1);
}
