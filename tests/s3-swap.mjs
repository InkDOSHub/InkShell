// Item S3 (owner priority 1: Linux in the page may use far more memory than the RAM without Safari killing the page;
// slow is fine, a crash is not). The page's DEFAULT settings in WebKit, guest RAM 384 MB (?mem=384, the WebKit cap since the S3 retake): zram (half the guest
// RAM, LZ4, priority 100) + an 8 GB swap disk in OPFS with the kernel in a Web Worker (unkernel.js swapDisk).
// Same program as T1 (#235): python3 (native) touches N MB of an anonymous mmap, one write per 4 KiB page.
//   R. 200 MB (fits in the RAM): the speed of RAM;
//   Z. MemAvailable + 60% of zram, with the swap disk off for this run (swapoff): the zram tier;
//   D. sized to fit this origin's storage quota (S3 retake: the swap disk is min(8 GB, quota - usage - a /data reserve);
//      round 4: a ~1 GB CI quota ran out at ~975 MB of swap -> OOM): MemAvailable + 60% of zram + 85% of the swap disk,
//      at most 1228 MB: the proof (rc 0, peak PSS < 1500 MB (CAP1500; was 1000), all browser processes, 2 s samples);
//   M. `memtest 512M` (the overlay command for the iPad proof) must end with "memtest OK".
// Reported: idle base PSS, peak PSS, time, MB/s swapped (out + in), zram mm_stat, PSS growth per GB swapped out, the
// slowdown of Z and D vs R (MB touched per second). Exit 1 when D does not finish with rc 0. Started from the T1 swap test (since removed).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const S3MEM = process.env.S3_MEM || '320'; // items F4, H5: WebKit default guest RAM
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
}).listen(8131);
const BASE = 'http://localhost:8131/index.html';
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
function pss() {
  let t = 0;
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[2]) || /\bnode\b|bwrap|xdg-dbus|Xvfb/.test(m[2])) continue;
      try { t += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1] / 1024; } catch (e) {}
    }
  } catch (e) {}
  return Math.round(t);
}
const PY = (mb) => [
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
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 's3-')), { viewport: { width: 1400, height: 900 } });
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
const R = {}; let err = '', pcl = '?', vmr = '?';
// a watchdog: the SUMMARY is written even when the browser hangs (the workflow's timeout would kill it silently)
const dog = setTimeout(() => { err += 'watchdog: no end after 50 min; '; say('WATCHDOG'); finish(); }, 50 * 60000);
const vm = async () => sh('echo PO=$(awk \'/^pswpout/ {print $2}\' /proc/vmstat) PI=$(awk \'/^pswpin/ {print $2}\' /proc/vmstat)');
async function run(key, mb, cap) {
  const r = (R[key] = { mb });
  const v0 = await vm();
  await p.waitForTimeout(3000);
  r.pss0 = pss();
  await sh("printf '%s\\n' " + PY(mb).map((l) => "'" + l + "'").join(' ') + ' > /tmp/t.py; echo wrote', 30000);
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `( timeout ${Math.round(cap / 1000)} python3 /tmp/t.py > /tmp/t.out 2>&1; echo "S3D|$?|" ) & echo started\r`);
  const t1 = Date.now(); let peak = r.pss0, done = null;
  for (;;) {
    const m = /S3D\|(\d+)\|/.exec(await text());
    peak = Math.max(peak, pss());
    if (m) { done = +m[1]; break; }
    if (Date.now() - t1 > cap + 60000) break;
    await p.waitForTimeout(2000);
  }
  r.ms = Date.now() - t1; r.rc = done; r.peak = peak;
  const out = await sh('echo OK=$(grep -c "check True" /tmp/t.out); tail -c 200 /tmp/t.out', 60000);
  const v1 = await vm();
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
let sizeGB = 8, dMB = 0, memt = '', notes = [], boot = 0, idle = 0, st = '', zst = '', swaps = '', mm = '', info = '';
try {
  // the default (8 GB); when that does not boot with swap: 4 GB (diagnostic)
  for (const gb of [8, 4]) {
    sizeGB = gb; st = '';
    const t0 = Date.now();
    say(`boot with ${gb} GB of swap`);
    try {
      await lim(p.goto(BASE + '?engine=unkernel&mem=' + S3MEM + (gb !== 8 ? '&swapgb=' + gb : '')), 60000, 'load');
      await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
      if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
      boot = Date.now() - t0;
      say(`prompt after ${boot} ms; ${await lim(p.evaluate(() => JSON.stringify((window.__uk || {}).swap || {})), 30000, 'info')}`);
      for (let i = 0; i < 20 && !/swap on|no swap/.test(st); i++) { st = await sh('cat /run/inksoc-swap /run/inksoc-zram 2>/dev/null; echo .', 30000); if (!/swap on|no swap/.test(st)) await p.waitForTimeout(3000); }
      say('swap status: ' + st.slice(-200));
      if (/swap on/.test(st)) break;
      notes.push(`${gb} GB: ${st.slice(-120) || 'no status'}`);
    } catch (e) { notes.push(`${gb} GB: ${String(e && e.message || e).slice(0, 120)}`); say('boot try failed: ' + (e && e.message || e)); }
  }
  zst = (/(?:no )?zram on[^)]*\)|no zram[^\n]*/.exec(st) || ['-'])[0];
  st = (/swap on[^)]*\)[^)]*\)|no swap[^\n]*/.exec(st) || ['?'])[0];
  info = await p.evaluate(() => JSON.stringify((window.__uk || {}).swap || {}));
  swaps = (await sh('echo SW: $(tail -n +2 /proc/swaps | awk \'{print $1, int($3/1024)"M", "prio", $5}\') MT=$(awk \'/^MemTotal/ {print int($2/1024)}\' /proc/meminfo)M')).replace(/^[\s\S]*SW: /, '');
  say(`[${TAG}] boot ${boot} ms; ${st}; ${zst}; ${info}; ${swaps}`);
  // SWAP-RA: S3_PC = vm.page-cluster for this run (A/B of the swap read-back size); empty = the page default
  if (process.env.S3_PC) await sh(`echo ${process.env.S3_PC} | sudo -n tee /proc/sys/vm/page-cluster`);
  pcl = (await sh('echo PC=$(cat /proc/sys/vm/page-cluster)')).replace(/^[\s\S]*PC=/, '').trim();
  // SWAP-RESERVE: S3_MF = vm.min_free_kbytes, S3_WSF = vm.watermark_scale_factor, S3_ZALGO = zram compressor (zram reset and swapon again)
  if (process.env.S3_MF) await sh(`echo ${process.env.S3_MF} | sudo -n tee /proc/sys/vm/min_free_kbytes`);
  if (process.env.S3_WSF) await sh(`echo ${process.env.S3_WSF} | sudo -n tee /proc/sys/vm/watermark_scale_factor`);
  if (process.env.S3_ZALGO) {
    const kb = +(await sh('echo MT=$(awk "/^MemTotal:/{print \\$2}" /proc/meminfo)')).replace(/^[\s\S]*MT=/, '').trim();
    const zr = await sh(`sudo -n swapoff /dev/zram0; echo 1 | sudo -n tee /sys/block/zram0/reset >/dev/null; echo ${process.env.S3_ZALGO} | sudo -n tee /sys/block/zram0/comp_algorithm >/dev/null; echo ${Math.floor(kb / 2)}K | sudo -n tee /sys/block/zram0/disksize >/dev/null; sudo -n mkswap /dev/zram0 >/dev/null; sudo -n swapon -p 100 /dev/zram0; echo ZR=$?`, 120000);
    say(`[${TAG}] zram reset to ${process.env.S3_ZALGO}: ${zr.slice(-200)}`);
  }
  vmr = (await sh('echo VM=mf$(cat /proc/sys/vm/min_free_kbytes),wsf$(cat /proc/sys/vm/watermark_scale_factor),zalgo:$(cat /sys/block/zram0/comp_algorithm 2>/dev/null | tr " " ","),free:$(awk "/^MemAvailable:/{print int(\\$2/1024)}" /proc/meminfo)MB')).replace(/^[\s\S]*VM=/, '').trim();
  const apk = (await sh('for i in $(seq 1 18); do apk add --native python3 > /tmp/apk.log 2>&1 && break; sleep 10; done; tail -n 1 /tmp/apk.log; echo PY=$(command -v python3 >/dev/null && echo 1 || echo 0)', 600000)).slice(-160);
  if (!/PY=1/.test(apk)) throw new Error('python3 not installed: ' + apk);
  await p.waitForTimeout(10000);
  idle = pss();
  say(`[${TAG}] idle base PSS ${idle} MB`);
  await run('R', 200, 300000);
  // Z: the zram tier alone: the swap disk off for this run
  const dev = /swap on/.test(st);
  const av = await sh('echo MA=$(awk \'/^MemAvailable/ {print $2}\' /proc/meminfo) ZD=$(cat /sys/block/zram0/disksize 2>/dev/null || echo 0)');
  const zmb = Math.round((val(av, 'MA') || 0) / 1024 + (val(av, 'ZD') || 0) / 1048576 * 0.6);
  if (dev && /zram on/.test(zst)) {
    await sh('for d in $(awk \'/^\\/dev\\/wd/ {print $1}\' /proc/swaps); do sudo -n swapoff $d; echo $d; done > /tmp/sw.lst; echo off', 300000);
    await run('Z', zmb, 600000);
    await sh('for d in $(cat /tmp/sw.lst); do sudo -n swapon -p 10 $d; done; echo on', 120000);
  }
  const sw = JSON.parse(info || '{}'), av2 = await sh('echo MA=$(awk \'/^MemAvailable/ {print $2}\' /proc/meminfo)');
  dMB = Math.min(1228, Math.round((val(av2, 'MA') || 0) / 1024 + (val(av, 'ZD') || 0) / 1048576 * 0.6 + (dev ? (sw.mb || 0) * 0.85 : 0)));
  say(`[${TAG}] D size ${dMB} MB (swap disk ${sw.mb} MB: ${sw.why})`);
  await run('D', dMB, 1800000);
  const mt = await sh('memtest 512M 2>&1 | tail -n 3', 900000);
  memt = (/memtest (OK|FAIL)[\s\S]*$/.exec(mt) || [mt.slice(-200) || 'no output'])[0];
  say(`[${TAG}] memtest: ${memt}`);
  mm = await sh('echo MM $(cat /sys/block/zram0/mm_stat 2>/dev/null); dmesg 2>/dev/null | grep -iE "oom|killed process" | tail -n 2');
} catch (e) { err = String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
clearTimeout(dog);
await ctx.close().catch(() => {});
finish();
function finish() {

const D = R.D, Z = R.Z, RR = R.R;
const slow = (x) => (x && RR && x.touch ? (RR.touch / x.touch).toFixed(1) + 'x' : '-');
const f = (r) => r ? `rc ${r.rc} ${r.ok ? 'OK' : 'FAIL'}, ${r.mb} MB in ${r.pyS ?? (r.ms / 1000).toFixed(0)} s (${r.touch} MB/s touched), out ${r.outMB} / in ${r.inMB} MB, ${r.mbs} MB/s swapped, PSS ${r.pss0} -> peak ${r.peak} MB, +${r.perGB} MB/GB out` : 'not run';
let sw = {}; try { sw = JSON.parse(info || '{}'); } catch (e) {}
// item CAP1500 (owner 5/12): the page cap was 1000 MB (an old iPad limit); the owner's iPhone self-test (4/12) kept the tab alive
// with the page plus 1.0-1.3 GB more (room probe), and every s3 since H5 (RAM 320) peaked 1011-1110 MB. Cap now 1500 MB (env CAP).
const CAP = +(process.env.CAP || 1500);
const pass = !!(D && D.ok && D.peak < CAP && /memtest OK/.test(memt));
const sum = [
  `[${TAG}] ${pass ? 'OK' : 'FAIL'} S3 ${dMB} MB program on ${S3MEM} MB guest RAM (${ver}); boot ${boot} ms`,
  `[${TAG}] storage quota ${sw.quotaMB} MB, used ${sw.usageMB} MB, reserve ${sw.reserveMB} MB, persisted ${sw.persisted} -> swap disk ${sw.mb} MB (${sw.why}); backend ${sw.backend}`,
  `[${TAG}] guest: ${st}; ${zst}; ${swaps.slice(0, 120)}${notes.length ? '; ' + notes.join('; ') : ''}`,
  `[${TAG}] vm.page-cluster ${pcl}`,
  `[${TAG}] vm ${vmr}`,
  `[${TAG}] idle base PSS ${idle} MB`,
  `[${TAG}] R RAM only: ${f(RR)}`,
  `[${TAG}] Z zram only: ${f(Z)}; slowdown vs RAM ${slow(Z)}`,
  `[${TAG}] D zram + disk: ${f(D)}; slowdown vs RAM ${slow(D)}`,
  `[${TAG}] ${D && D.peak < CAP ? 'OK' : 'FAIL'} page peak PSS < ${CAP} MB: ${D ? D.peak : '-'} MB`,
  `[${TAG}] ${/memtest OK/.test(memt) ? 'OK' : 'FAIL'} memtest 512M: ${memt.slice(0, 220)}`,
  `[${TAG}] zram mm_stat (orig compr used limit max same compacted): ${mm.slice(0, 200)}`,
  ...(err ? [`[${TAG}] ERROR: ${err.slice(0, 300)}`] : []),
].join('\n');
fs.writeFileSync('s3-summary.txt', sum + '\n');
say('=== SUMMARY ===\n' + sum);
srv.close();
process.exit(pass ? 0 : 1);
}
