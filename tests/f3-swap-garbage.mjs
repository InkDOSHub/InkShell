// Item F3 (MEASURE ONLY): what the swap disk path leaves behind as JS garbage in the page's web process (MEM1 estimated ~1 B per byte swapped).
// One fresh boot per run (?engine=unkernel&mem=384, kernel in a Worker, 8 GB-plan OPFS swap disk + zram, S3 defaults), then `memtest 820M` alone.
// MODE=off (stock), stat (swapcopy.js counters only), 1 (counters + buffer reuse patch). Reported: page PSS and "other anon" (JS heap + malloc;
// the wasm Memory is a separate bucket) before / peak / 15 s after, MB swapped out / in (guest /proc/vmstat), garbage per MB swapped
// (anon peak - anon before) / (out + in), block ops and segments from the Worker, memtest rc. Based on tests/s3-swap.mjs + mem1-page-memory.mjs.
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
}).listen(8133);
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const MODE = process.env.MODE || 'off', MB = +(process.env.MB || 820);
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const BASE = 'http://localhost:8133/index.html';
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

const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'f3-')), { viewport: { width: 1400, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
let err = '';
p.on('pageerror', (e) => say('[page error] ' + e.message));
p.on('crash', () => { err += 'page crashed; '; say('[page crash]'); });
p.on('console', (m) => { const t = m.text(); if (/\[host\]|inksoc-uk-setup|swap/i.test(t)) say('[console] ' + t.slice(0, 300)); });
const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
let seq = 0;
const sh = async (cmd, ms = 60000) => {
  const id = ++seq; await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `${cmd}; echo F3E${id}$((1+1))\r`);
  const s = await until(new RegExp(`^F3E${id}2\\s*$`, 'm'), ms);
  return s == null ? '' : s.slice(0, s.search(new RegExp(`^F3E${id}2`, 'm'))).replace(/\s+/g, ' ');
};
const val = (s, k) => { const m = new RegExp(k + '=(\\d+)').exec(s); return m ? +m[1] : null; };
const vm = async () => { const s = await sh('echo PO=$(awk \'/^pswpout/ {print $2}\' /proc/vmstat) PI=$(awk \'/^pswpin/ {print $2}\' /proc/vmstat)'); return { po: val(s, 'PO'), pi: val(s, 'PI') }; };
const ukInfo = () => lim(p.evaluate(() => { const u = window.__uk || {}; const s = u.swapcopy || {}; return JSON.stringify({ swap: u.swap || {}, sc: { on: s.on, mode: s.mode, patched: s.patched, applied: s.applied, missed: s.missed, error: s.error, stats: s.stats } }); }), 30000, 'uk info').then((x) => JSON.parse(x));

const R = { mode: MODE, mb: MB };
let done = false;
const dog = setTimeout(() => { err += 'watchdog: no end after 12 min; '; say('WATCHDOG'); finish(); }, 12 * 60000);
try {
  const t0 = Date.now();
  await lim(p.goto(BASE + '?engine=unkernel&mem=384' + (MODE !== 'off' ? '&swapcopy=' + MODE : '')), 60000, 'load');
  await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  R.boot = Date.now() - t0;
  let st = '';
  for (let i = 0; i < 20 && !/swap on|no swap/.test(st); i++) { st = await sh('cat /run/inksoc-swap /run/inksoc-zram 2>/dev/null; echo .', 30000); if (!/swap on|no swap/.test(st)) await p.waitForTimeout(3000); }
  R.swap = (/swap on[^)]*\)|no swap[^\n]*/.exec(st) || ['?'])[0].slice(0, 100);
  R.zram = (/zram on[^)]*\)|no zram[^\n]*/.exec(st) || ['-'])[0].slice(0, 80);
  say(`boot ${R.boot} ms; ${R.swap}; ${R.zram}`);
  await p.waitForTimeout(15000);
  const info0 = await ukInfo(); R.sc = info0.sc; R.plan = info0.swap;
  say(`swapcopy info ${JSON.stringify(info0.sc)}`);
  R.before = sample(); const v0 = await vm();
  say(`before: ${JSON.stringify(R.before)}`);
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `( timeout 600 memtest ${MB}M > /tmp/mt.out 2>&1; echo "F3D|$?|" ) & echo started\r`);
  const t1 = Date.now(); let pk = R.before, pkAnon = R.before, rc = null;
  const series = [];
  for (;;) {
    const m = /F3D\|(\d+)\|/.exec(await text());
    const s = sample(); series.push(s.anon);
    if (s.total > pk.total) pk = s;
    if (s.anon > pkAnon.anon) pkAnon = s;
    if (m) { rc = +m[1]; break; }
    if (Date.now() - t1 > 600000) break;
    await p.waitForTimeout(1500);
  }
  R.ms = Date.now() - t1; R.rc = rc; R.peak = pk; R.pkAnon = pkAnon.anon;
  R.mt = (await sh('tail -n 1 /tmp/mt.out', 60000)).slice(-200);
  const v1 = await vm();
  R.outMB = Math.round(((v1.po || 0) - (v0.po || 0)) * 4 / 1024); R.inMB = Math.round(((v1.pi || 0) - (v0.pi || 0)) * 4 / 1024);
  R.after0 = sample();
  await p.waitForTimeout(15000);
  R.after = sample();
  const info1 = await ukInfo(); R.sc = info1.sc;
  R.series = series.filter((_, i) => i % 4 === 0).join(',');
  say(`peak: ${JSON.stringify(pk)}; after: ${JSON.stringify(R.after)}; mt: ${R.mt}; out ${R.outMB} in ${R.inMB}`);
} catch (e) { err += String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
clearTimeout(dog);
await ctx.close().catch(() => {});
finish();
function finish() {
  if (done) return; done = true;
  const b = R.before || {}, pk = R.peak || {}, af = R.after || {};
  const sw = (R.outMB || 0) + (R.inMB || 0), gr = R.pkAnon != null && b.anon != null ? R.pkAnon - b.anon : null;
  const st = R.sc && R.sc.stats || {};
  const ok = R.rc === 0 && /memtest OK/.test(R.mt || '');
  const sum = [
    `[${TAG}] ${ok ? 'OK' : 'FAIL'} F3 mode=${MODE}: memtest ${MB}M rc ${R.rc} (${(R.mt || '').slice(0, 80)}), ${R.ms ? Math.round(R.ms / 1000) : '-'} s; ${R.swap}; ${R.zram}`,
    `[${TAG}] patch: ${R.sc ? JSON.stringify({ applied: (R.sc.applied || []).length, missed: R.sc.missed, error: R.sc.error }) : 'off'}`,
    `[${TAG}] swapped: out ${R.outMB} MB, in ${R.inMB} MB (guest vmstat); Worker block ops ${st.ops ?? '-'} (rd ${st.rd ?? '-'}, wr ${st.wr ?? '-'}), segments ${st.segs ?? '-'}, MB read ${st.bytesRead != null ? Math.round(st.bytesRead / 1048576) : '-'} / written ${st.bytesWritten != null ? Math.round(st.bytesWritten / 1048576) : '-'}, async waits ${st.waits ?? '-'}`,
    `[${TAG}] page PSS before ${b.total} -> peak ${pk.total} -> after 15 s ${af.total} MB (web ${b.web} -> ${pk.web} -> ${af.web})`,
    `[${TAG}] other anon (JS heap+malloc) before ${b.anon} -> peak ${R.pkAnon} -> after ${af.anon} MB; wasm Memory ${b.big} -> ${pk.big} -> ${af.big} MB`,
    `[${TAG}] garbage per MB swapped (anon growth / (out+in)): ${gr != null && sw ? (gr / sw).toFixed(2) : '-'} MB/MB (growth ${gr} MB over ${sw} MB); per MB out: ${gr != null && R.outMB ? (gr / R.outMB).toFixed(2) : '-'}`,
    `[${TAG}] anon series (every ~6 s): ${(R.series || '').slice(0, 200)}`,
    ...(err ? [`[${TAG}] ERROR: ${err.slice(0, 300)}`] : []),
  ].join('\n');
  fs.writeFileSync(`f3-summary-${MODE}.txt`, sum + '\n');
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(ok ? 0 : 1);
}
