// Item BENCH-PAR (measure only): `bench --par N` runs N copies of the CPU-heavy rows (awk loop, gzip, sort; BusyBox and, when
// installed, the faster versions) at once. This test boots the page [CI-WebKit] with 1, 2 and 4 cores (Settings value `cpus` in
// localStorage 'uk-machine'; the server sends COOP/COEP so the page is cross-origin isolated like the Hub, else only 1 core exists),
// runs `bench --par <cores>` and prints a table cores x row -> ms and speedup (= N x t1 / tN). Gate for CORES-AUTO: some 2+ core
// speedup >= 1.5x on parallel work. Harness copied from tests/wdb-read.mjs. 1 browser, 1 rep.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const COI = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404, COI); res.end(); return; }
  const size = fs.statSync(p).size, h = { ...COI, 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8133);
const BASE = 'http://localhost:8133/index.html';
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const CORES = (process.env.CORES || '1,2,4').split(',').map(Number);
const MEM = process.env.PAR_MEM || '256';
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const R = {}; // R[cores] = { nproc, iso, rows: [{row, ver, t1, tn, sp}], err }
let err = '';
const dog = setTimeout(() => { err += 'watchdog: no end after 35 min; '; say('WATCHDOG'); finish(); }, 35 * 60000);

async function one(cores) {
  const r = R[cores] = { nproc: '?', iso: '?', rows: [], err: '' };
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'bp-')), { viewport: { width: 1400, height: 900 } });
  try {
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => say('[page error] ' + e.message));
    p.on('console', (m) => { const t = m.text(); if (/\[host\]|Workers|CPUs|did not start/i.test(t)) say('[console] ' + t.slice(0, 200)); });
    const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
    const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
    const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
    let seq = 0;
    const sh = async (cmd, ms = 60000) => {
      const id = ++seq; await p.evaluate(() => term.clear());
      await p.evaluate((t) => send(t), `${cmd}; echo PBE${id}$((1+1))\r`);
      const s = await until(new RegExp(`^PBE${id}2\\s*$`, 'm'), ms);
      return s == null ? '' : s.slice(0, s.search(new RegExp(`^PBE${id}2`, 'm')));
    };
    await p.addInitScript((n) => { try { if (!localStorage.getItem('uk-machine')) localStorage.setItem('uk-machine', JSON.stringify({ cpus: n })); } catch (e) {} }, cores);
    await lim(p.goto(BASE + '?engine=unkernel&mem=' + MEM), 60000, 'load');
    r.iso = await p.evaluate(() => String(crossOriginIsolated));
    await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
    const np = await sh('echo NP=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo); ls /usr/local/bin/awk /usr/local/bin/gzip /usr/local/bin/sort 2>&1 | tr "\\n" " "', 30000);
    r.nproc = (/NP=(\d+)/.exec(np) || [0, '?'])[1];
    say(`[${TAG}] cores ${cores}: isolated ${r.iso}, nproc ${r.nproc}; ${np.replace(/\s+/g, ' ').slice(-120)}`);
    const out = await sh(`BENCH_INSTALL=0 bench --par ${cores} 2>&1 | grep -E "^(PAR|usage)|not found"`, 600000);
    for (const l of out.split('\n')) {
      const m = /PAR cores=(\S+) n=(\d+) row=(\S+) ver=(\S+) t1=(\d+) tn=(\d+) speedup10=(\d+)/.exec(l);
      if (m) r.rows.push({ row: m[3], ver: m[4], t1: +m[5] / 10, tn: +m[6] / 10, sp: +m[7] / 10 });
    }
    say(`[${TAG}] cores ${cores}: ${r.rows.length} rows: ` + r.rows.map((x) => `${x.row}/${x.ver} ${x.t1}->${x.tn} ms ${x.sp}x`).join('; '));
    if (!r.rows.length) r.err = 'no PAR lines: ' + out.replace(/\s+/g, ' ').slice(0, 150);
  } catch (e) { r.err = String(e && e.message || e).slice(0, 200); say('ERROR ' + (e && e.stack || e)); }
  await ctx.close().catch(() => {});
}
try { for (const c of CORES) await one(c); } catch (e) { err += String(e && e.message || e); }
clearTimeout(dog);
finish();
function finish() {
  const L = [];
  let best2 = 0, best4 = 0;
  for (const c of CORES) {
    const r = R[c]; if (!r) continue;
    for (const x of r.rows) { if (c === 2 && x.sp > best2) best2 = x.sp; if (c === 4 && x.sp > best4) best4 = x.sp; }
    L.push(`[${TAG}] cores ${c} (nproc ${r.nproc}, isolated ${r.iso}): ` + (r.rows.map((x) => `${x.row}/${x.ver === 'busybox' ? 'bb' : 'fast'} ${x.t1}->${x.tn} ms ${x.sp}x`).join(' | ') || 'FAIL ' + r.err));
  }
  const ok2 = best2 >= 1.5, ok4 = best4 >= 1.5;
  const have = CORES.every((c) => R[c] && R[c].rows.length);
  const verdict = !have ? 'INCOMPLETE' : (ok2 || ok4) ? 'PASS' : 'FAIL';
  L.push(`[${TAG}] GATE CORES-AUTO: ${verdict} (best 2-core speedup ${best2.toFixed(1)}x, 4-core ${best4.toFixed(1)}x; needs >= 1.5x on parallel work)`);
  if (err) L.push(`[${TAG}] ERROR: ${err.slice(0, 200)}`);
  const sum = L.slice(0, 15).join('\n');
  fs.writeFileSync('bench-par-summary.txt', sum + '\n');
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(have ? 0 : 1);
}
