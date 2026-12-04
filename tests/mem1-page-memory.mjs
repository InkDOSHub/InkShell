// Item MEM1 (measure only): where the WebKit page memory goes during one realistic sequence, the page's DEFAULT settings
// (?engine=unkernel&mem=384: kernel in a Worker, zram + OPFS swap disk, same launch as tests/s3-swap.mjs).
// Sequence: boot -> idle -> apk add python3 (WASM catalog, 31 MB through Wisp) -> wget of a ~60 MB public file -> apk add --native nodejs
// -> rest 20 s -> memtest 512M (zram + swap disk) -> rest 15 s. A host-side sampler (every 2 s, no page calls) takes total PSS of all browser
// processes (smaps_rollup) and, for the web-content process(es), PSS by mapping kind from /proc/PID/smaps (tests/m11-apk-memory.mjs webMaps):
// big anonymous reservations (>= 256 MB virtual: the wasm Memory = guest RAM, zram lives inside it), anonymous executable (JIT/compiled wasm),
// other anonymous (JS heap + malloc: Wisp garbage, swap/OPFS buffers), files. After each stage the guest reports meminfo, zram mm_stat, swap
// used and the NIC rx bytes (the Wisp traffic; M11/M16: ~3 B of garbage per byte). Output: a timeline + a per-stage table + SUMMARY.
// usage: BROWSER=webkit node tests/mem1-page-memory.mjs   [CI-WebKit], 1 rep.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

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
// one sample: PSS by process class (smaps_rollup) + the web process(es) by mapping kind (smaps)
function sample() {
  const o = { ui: 0, web: 0, net: 0, gpu: 0, other: 0, total: 0, big: 0, code: 0, anon: 0, file: 0, bigList: [], topAnon: [] };
  let pids = [];
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[2]) || /\bnode\b/.test(m[2])) continue;
      const c = classOf(m[2]);
      if (!c) continue;
      let kb = 0;
      try { kb = +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) { continue; }
      o[c] += kb / 1024; o.total += kb / 1024;
      if (c === 'web') pids.push(m[1]);
    }
  } catch (e) {}
  for (const pid of pids) {
    try {
      let cur = null;
      const flush = () => {
        if (!cur) return; const mb = cur.pss / 1024;
        if (cur.anon && cur.size >= 256 * 1048576) { o.big += mb; if (mb >= 1) o.bigList.push(`${(cur.size / 1073741824).toFixed(1)}G:${Math.round(mb)}`); }
        else if (cur.anon && /x/.test(cur.perm)) o.code += mb;
        else if (cur.anon) { o.anon += mb; if (mb >= 8) o.topAnon.push(Math.round(mb)); }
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
  for (const k of ['ui', 'web', 'net', 'gpu', 'other', 'total', 'big', 'code', 'anon', 'file']) o[k] = Math.round(o[k]);
  o.topAnon = o.topAnon.sort((a, b) => b - a).slice(0, 4);
  return o;
}

// a real file for the wget stage: the Alpine virt ISO (~60 MB)
let isoUrl = null;
try {
  const idx = await (await fetch('http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/')).text();
  const f = (/href="(alpine-virt-[\d.]+-x86_64\.iso)"/.exec(idx) || [])[1];
  if (f) isoUrl = `http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/${f}`;
} catch (e) { say('public listing failed: ' + e.message); }

const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'mem1-')), { viewport: { width: 1400, height: 900 } });
const ver = ctx.browser() ? ctx.browser().version() : (WK ? 'webkit' : 'chromium');
const p = ctx.pages()[0] || await ctx.newPage();
let err = '';
p.on('pageerror', (e) => say('[page error] ' + e.message));
p.on('crash', () => { err += 'page crashed; '; say('[page crash]'); });
const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
let seq = 0;
const sh = async (cmd, ms = 60000) => {
  const id = ++seq; await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `${cmd}; echo M1E${id}$((1+1))\r`);
  const s = await until(new RegExp(`^M1E${id}2\\s*$`, 'm'), ms);
  return s == null ? null : s.slice(0, s.search(new RegExp(`^M1E${id}2`, 'm'))).replace(/\s+/g, ' ');
};
const val = (s, k) => { const m = new RegExp(k + '=(-?\\d+)').exec(s || ''); return m ? +m[1] : null; };

// host-side timeline, every 2 s, no page calls
const tl = []; let stage = 'boot';
const timer = setInterval(() => { try { const s = sample(); s.t = Math.round((Date.now() - T0) / 1000); s.stage = stage; tl.push(s); } catch (e) {} }, 2000);
// guest view after a stage (shell line, parsed by key)
async function guest() {
  const r = await sh('echo GA=$(awk \'/^AnonPages/ {print int($2/1024)}\' /proc/meminfo) GC=$(awk \'/^Cached/ {print int($2/1024)}\' /proc/meminfo) GS=$(awk \'/^Shmem:/ {print int($2/1024)}\' /proc/meminfo) GF=$(awk \'/^MemFree/ {print int($2/1024)}\' /proc/meminfo) GT=$(awk \'/^MemTotal/ {print int($2/1024)}\' /proc/meminfo) SU=$(awk \'/^SwapTotal/ {t=$2} /^SwapFree/ {f=$2} END {print int((t-f)/1024)}\' /proc/meminfo) ZU=$(awk \'{print int($3/1048576)}\' /sys/block/zram0/mm_stat 2>/dev/null || echo -1) ZO=$(awk \'{print int($1/1048576)}\' /sys/block/zram0/mm_stat 2>/dev/null || echo -1) RX=$(awk \'/eth0|enp|ens/ {gsub(":"," "); print int($2/1048576)}\' /proc/net/dev | head -n 1)', 60000);
  return r ? { anon: val(r, 'GA'), cache: val(r, 'GC'), shmem: val(r, 'GS'), free: val(r, 'GF'), total: val(r, 'GT'), swapUsed: val(r, 'SU'), zramUsed: val(r, 'ZU'), zramOrig: val(r, 'ZO'), rxMB: val(r, 'RX') } : null;
}
const rows = [];
async function stg(name, fn) {
  stage = name; const t0 = Date.now(), i0 = tl.length; let out = '';
  try { out = (await fn()) || ''; } catch (e) { out = 'ERR ' + (e && e.message || e); err += `${name}: ${out}; `; }
  const ms = Date.now() - t0;
  await p.waitForTimeout(2500);
  const seg = tl.slice(i0), last = tl[tl.length - 1] || sample();
  const pk = seg.reduce((a, s) => (s.total > a.total ? s : a), last);
  let g = null; try { g = await guest(); } catch (e) {}
  const r = { name, ms, out: out.slice(-120), peak: pk, end: last, g };
  rows.push(r);
  say(`[${TAG}] ${name}: ${ms} ms; peak PSS ${pk.total} (web ${pk.web}: guest Memory ${pk.big} code ${pk.code} anon ${pk.anon} file ${pk.file}; net ${pk.net} ui ${pk.ui} gpu ${pk.gpu}); end PSS ${last.total}; guest ${JSON.stringify(g)}; ${out.slice(-100)}`);
}
let wc = "?", gc = "?";
const DOG = process.env.HX ? 52 : 40;
const dog = setTimeout(() => { err += 'watchdog ' + DOG + ' min; '; say('WATCHDOG'); finish(); }, DOG * 60000);
let boot = 0, f1 = null;
try {
  const t0 = Date.now();
  await lim(p.goto(BASE + '?engine=unkernel&mem=' + (process.env.MEM || 384) + (process.env.WISPCOPY ? '&wispcopy=' + process.env.WISPCOPY : '') + (process.env.UKGC ? '&ukgc=' + process.env.UKGC : '') + (process.env.UKGCMB ? '&ukgcmb=' + process.env.UKGCMB : '')), 60000, 'load');
  await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  boot = Date.now() - t0;
  say(`prompt after ${boot} ms`);
  await stg('1 boot + 10 s idle', async () => { await p.waitForTimeout(10000); return await sh('cat /run/inksoc-swap /run/inksoc-zram 2>/dev/null | tr "\\n" " "; echo', 30000); });
  if (process.env.WGET25 && isoUrl) await stg('1b wget 25 MB via Wisp', async () => {
    // item F1: exact rx bytes from the NIC counter, wall time on the host; garbage per byte = anon growth / MB received
    const rx = async () => val(await sh('echo RXB=$(awk \'/eth0|enp|ens/ {gsub(":"," "); print $2}\' /proc/net/dev | head -n 1)', 30000), 'RXB');
    const r0 = await rx(), a0 = sample(), t1 = Date.now();
    await sh(`timeout 300 sh -c 'wget -q -O - ${isoUrl} | head -c 26214400 > /dev/null'; echo rc=$?`, 330000);
    const ms = Date.now() - t1, r1 = await rx(), a1 = sample();
    const mb = (r1 - r0) / 1048576; let pk = a1; for (const x of tl.slice(-Math.ceil(ms / 2000) - 2)) if (x.total > pk.total) pk = x;
    f1 = { mb: +mb.toFixed(1), s: +(ms / 1000).toFixed(1), mbps: +(mb / (ms / 1000)).toFixed(2), anon: a1.anon - a0.anon, pss: pk.total - a0.total, perMB: +((a1.anon - a0.anon) / Math.max(mb, 1)).toFixed(2) };
    return JSON.stringify(f1);
  });
  // item HX (owner 4/12): all memory items on at once (H5 320 MB, GC bursts every 2 MB, H6 swap settings, H7 defaults), one tab, no
  // reload, 3 laps: idle (5 min in lap 1, HX_IDLE s after), daily (lap 1 installs python3 + nodejs; python3 x3, node, 60 MB wget),
  // long trip (memtest HX_TRIP: the CI storage quota of 1000 MB caps the swap disk near 490 MB, 768M hung the CI guest for 15 min in round 1, so 512M (s3 runs it in ~5 s)), daily again.
  // Per lap: page peak, MB written to the swap disk in daily stages (want ~0), trip rc, end PSS vs lap 1, daily time vs lap 1.
  if (process.env.HX) {
    const DW = "d=$(grep -v zram /proc/swaps | grep '^/dev' | head -n 1 | cut -d' ' -f1 | sed 's#/dev/##'); w() { if [ -n \"$d\" ]; then set -- $(cat /sys/block/$d/stat); echo $7; else echo 0; fi; }; a=$(w); e=0; ";
    const DE = "; echo rc=$e DISKMB=$(( ($(w) - a) / 2048 ))", TRIP = process.env.HX_TRIP || '512M';
    for (let L = 1; L <= 3; L++) {
      await stg(`L${L} idle`, async () => { await p.waitForTimeout((L === 1 ? +(process.env.HX_IDLE1 || 300) : +(process.env.HX_IDLE || 60)) * 1000); });
      const daily = (tag) => stg(`L${L} ${tag}`, () => sh(DW + (L === 1 && tag === 'daily' ? 'apk add --no-mirror python3 > /dev/null 2>&1 || e=1; timeout 540 apk add --native nodejs > /dev/null 2>&1 || e=2; ' : '') +
        'for i in 1 2 3; do python3 -c "print(sum(range(10**6)))" > /dev/null || e=3; done; node -e "console.log([...Array(1e5).keys()].reduce((a,b)=>a+b))" > /dev/null || e=4; ' +
        (isoUrl ? `timeout 300 wget -q -O /dev/null ${isoUrl} || e=5` : 'true') + DE, 900000));
      await daily('daily');
      await stg(`L${L} trip memtest ${TRIP}`, () => sh(DW + `memtest ${TRIP} > /tmp/hx-mt 2>&1 || e=$?; tail -n 1 /tmp/hx-mt` + DE, 900000));
      await daily('daily2');
    }
    for (const k of ['URBAN', 'CORNERS', 'WGET25']) delete process.env[k];
    Object.assign(process.env, { ONLYURBAN: '1', NONODE: '1', NOMEM: '1' });
  }
  // item H3: one corner at a time. D = disk writes without network; P = WASM program runs (page side), after python3 is installed
  if (process.env.CORNERS) await stg('D dd 100 MB to disk, no network', () => sh('dd if=/dev/urandom of=/root/h3.bin bs=1M count=100 2>&1 | tail -n 1; sync; rm -f /root/h3.bin; sync; echo rc=$?', 300000));
  // item H6: a guest command after boot (swappiness, zram size) and URBAN-only runs (no install stages)
  if (process.env.PRE) say('PRE: ' + await sh(process.env.PRE, 60000));
  if (!process.env.ONLYURBAN) await stg('2 apk add python3 (WASM, 31 MB via Wisp)', () => sh('apk add --no-mirror python3 2>&1 | tail -n 1; echo rc=$?', 600000));
  if (process.env.CORNERS) await stg('P python3 x5, no install', () => sh('for i in 1 2 3 4 5; do python3 -c "print(sum(range(10**6)))"; done 2>&1 | tail -n 1; echo rc=$?', 300000));
  if (isoUrl && !process.env.ONLYURBAN) await stg('3 wget ~60 MB public file -> /dev/null', () => sh(`timeout 540 wget -q -O /dev/null ${isoUrl}; echo rc=$?`, 600000));
  // item H5: daily programs of growing size in the guest RAM; how much goes to zram and to the swap DISK (write sectors of the device)
  if (process.env.URBAN) for (const sz of (process.env.URBAN_SIZES || '150M,250M,350M').split(',')) await stg('U memtest ' + sz, () => sh("d=$(grep -v zram /proc/swaps | grep '^/dev' | head -n 1 | cut -d' ' -f1 | sed 's#/dev/##'); w() { if [ -n \"$d\" ]; then set -- $(cat /sys/block/$d/stat); echo $7; else echo 0; fi; }; z() { set -- $(cat /sys/block/zram0/stat 2>/dev/null || echo 0 0 0 0 0 0 0); echo $7; }; a=$(w); b=$(z); memtest " + sz + " 2>&1 | tail -n 1; echo DISKMB=$(( ($(w) - a) / 2048 )) ZRAMMB=$(( ($(z) - b) / 2048 ))", 600000));
  if (!process.env.NONODE) await stg('4 apk add --native nodejs', () => sh('timeout 540 apk add --native nodejs 2>&1 | tail -n 1; echo rc=$?', 600000));
  await stg('5 rest 20 s', async () => { await p.waitForTimeout(20000); });
  if (!process.env.NOMEM) await stg('6 memtest 512M (zram + swap disk)', () => sh('memtest 512M 2>&1 | tail -n 2', 900000));
  if (!process.env.NOMEM) await stg('7 rest 15 s', async () => { await p.waitForTimeout(15000); });
} catch (e) { err += String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
try { wc = await lim(p.evaluate(() => JSON.stringify((window.__uk || {}).wispcopy || {})), 5000, 'wispcopy'); gc = await lim(p.evaluate(() => JSON.stringify((window.__uk || {}).gc || {})), 5000, 'gc'); } catch (e) {}
clearInterval(timer); clearTimeout(dog);
await ctx.close().catch(() => {});
finish();
function hx() { // item HX: one line per lap + the verdict
  const lap = (L) => { const rs = rows.filter((r) => r.name.startsWith(`L${L} `)), g = (n) => rs.find((r) => r.name === `L${L} ${n}` || r.name.startsWith(`L${L} ${n} `));
    if (!rs.length) return null; const d1 = g('daily'), d2 = g('daily2'), tr = g('trip');
    return { L, peak: Math.max(...rs.map((r) => r.peak.total)), disk: [d1, d2].map((r) => (r ? val(r.out, 'DISKMB') : null)), drc: [d1, d2].map((r) => (r ? val(r.out, 'rc') : null)), trc: tr ? val(tr.out, 'rc') : null, tdisk: tr ? val(tr.out, 'DISKMB') : null, ts: tr ? Math.round(tr.ms / 1000) : null, end: d2 ? d2.end.total : null, d2s: d2 ? Math.round(d2.ms / 1000) : null }; };
  const ls = [1, 2, 3].map(lap), l1 = ls[0];
  const ok = (x) => x && x.peak < 1000 && x.disk.every((d) => d !== null && d <= 16) && x.drc.every((r) => r === 0) && x.trc === 0 && (!l1 || x.end <= l1.end + 60) && (!l1 || x.d2s <= Math.max(l1.d2s * 1.3, l1.d2s + 5));
  return [...ls.map((x, i) => (x ? `[${TAG}] ${ok(x) ? 'OK  ' : 'FAIL'} HX lap ${x.L}: peak ${x.peak} MB (< 1000); daily swap disk ${x.disk.join('/')} MB (<= 16), rc ${x.drc.join('/')}; trip rc ${x.trc} in ${x.ts} s, disk ${x.tdisk} MB; end PSS ${x.end} MB (lap 1 ${l1 && l1.end}); daily2 ${x.d2s} s (lap 1 ${l1 && l1.d2s})` : `[${TAG}] FAIL HX lap ${i + 1}: not run`)),
    `[${TAG}] HX RESULT ${ls.every(ok) ? 'OK' : 'FAIL'}: ${ls.map((x, i) => 'lap ' + (i + 1) + ' ' + (ok(x) ? 'ok' : 'fail')).join(', ')}`];
}
function finish() {
  say('timeline (t s | stage | total | web guestMem code anon file | net ui gpu | top anon maps):');
  for (const s of tl.filter((_, i) => i % 3 === 0 || i === tl.length - 1)) console.log(`  ${s.t}\t${s.stage.slice(0, 22)}\t${s.total}\t${s.web}: ${s.big} ${s.code} ${s.anon} ${s.file}\t${s.net} ${s.ui} ${s.gpu}\t${s.topAnon.join(',')}\t${s.bigList.join(' ')}`);
  const top = tl.reduce((a, s) => (s.total > a.total ? s : a), { total: 0, stage: '-', t: 0, big: 0, code: 0, anon: 0, file: 0, web: 0, net: 0, ui: 0, gpu: 0 });
  const R = (n) => rows.find((r) => r.name.startsWith(n));
  const idle = R('1'), after = R('7');
  const d = (a, b, k) => (a && b ? b[k] - a[k] : '-');
  const sum = [
    `[${TAG}] ${tl.length ? 'OK' : 'FAIL'} MEM1 page memory timeline (${ver}); boot ${boot} ms; ${tl.length} samples every 2 s`,
    `[${TAG}] PEAK PSS ${top.total} MB at ${top.t} s in "${top.stage}": web ${top.web} (guest wasm Memory ${top.big}, code ${top.code}, other anon ${top.anon}, files ${top.file}) + net ${top.net} + ui ${top.ui} + gpu ${top.gpu}`,
    ...rows.map((r) => `[${TAG}] ${r.name}: ${Math.round(r.ms / 1000)} s, peak ${r.peak.total} (Memory ${r.peak.big}, anon ${r.peak.anon}, code ${r.peak.code}, file ${r.peak.file}, other procs ${r.peak.net + r.peak.ui + r.peak.gpu}); end ${r.end.total}; guest anon ${r.g && r.g.anon} cache ${r.g && r.g.cache} swapUsed ${r.g && r.g.swapUsed} zram ${r.g && r.g.zramUsed}/${r.g && r.g.zramOrig} rx ${r.g && r.g.rxMB} MB${r.name.startsWith('U ') ? '; ' + String(r.out || '').slice(-70) : ''}`),
    `[${TAG}] idle -> end: PSS ${idle ? idle.end.total : '-'} -> ${after ? after.end.total : '-'}; anon ${idle ? idle.end.anon : '-'} -> ${after ? after.end.anon : '-'}; Memory ${idle ? idle.end.big : '-'} -> ${after ? after.end.big : '-'}`,
    `[${TAG}] wispcopy=${process.env.WISPCOPY || '(default)'} state ${wc}`,
    `[${TAG}] ukgc=${process.env.UKGC || 'off'} (item H1) state ${gc}`,
    ...(f1 ? [`[${TAG}] 25 MB wget: ${f1.mb} MB in ${f1.s} s = ${f1.mbps} MB/s; anon +${f1.anon} MB (${f1.perMB} MB per MB), peak PSS +${f1.pss} MB`] : []),
    ...(process.env.HX ? hx() : []),
    ...(err ? [`[${TAG}] ERROR: ${err.slice(0, 300)}`] : []),
  ].join('\n');
  fs.writeFileSync((process.env.OUT || 'mem1') + '-summary.txt', sum + '\n');
  fs.writeFileSync((process.env.OUT || 'mem1') + '-timeline.json', JSON.stringify({ tl, rows }));
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(tl.length && !err ? 0 : 1);
}
