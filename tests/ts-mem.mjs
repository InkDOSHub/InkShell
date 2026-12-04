// Item TS-MEM (measure only): what the R4 Turnstile check costs the WebKit page. Default page (no ?mem: 256 MB guest RAM),
// fresh profile per run, alternating 3 runs WITH Turnstile (challenges.cloudflare.com loads its iframe; headless WebKit gets
// error 600010 on the real sitekey and the own relay is dropped, the same path a failing iPad takes) and 3 runs WITHOUT
// (that host blocked by the test: the script fails at once, the own relay is dropped the same way). Per run: time to the shell
// prompt, iframes in the page, relay token result, total and web-process PSS at prompt +10 s and +40 s, and time of a small
// download through Wisp (APKINDEX ~1 MB). Host-side PSS sampler as tests/mem1-page-memory.mjs.
// usage: BROWSER=webkit node tests/ts-mem.mjs   [CI-WebKit]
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
const BASE = 'http://localhost:8133/index.html';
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


const RUNS = +(process.env.RUNS || 3);
const med = (a) => { const b = a.filter((x) => x != null).sort((x, y) => x - y); return b.length ? b[Math.floor((b.length - 1) / 2)] : null; };
const out = [];
let err = '';
async function run(withTs, n) {
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'tsmem-')), { viewport: { width: 1400, height: 900 } });
  if (!withTs) await ctx.route(/challenges\.cloudflare\.com/, (r) => r.abort());
  const p = ctx.pages()[0] || await ctx.newPage();
  const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('no answer in ' + ms + ' ms: ' + what)), ms))]);
  const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'terminal').then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) return null; await p.waitForTimeout(250); } };
  const r = { mode: withTs ? 'with' : 'without', n };
  let peak = 0; const tick = setInterval(() => { try { const s = sample(); if (s.total > peak) peak = s.total; } catch (e) {} }, 1000);
  try {
    const t0 = Date.now();
    await lim(p.goto(BASE), 60000, 'load');
    await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
    r.boot = Date.now() - t0;
    await p.waitForTimeout(10000);
    const s10 = sample(); r.pss10 = s10.total; r.web10 = s10.web; r.anon10 = s10.anon;
    const st = await lim(p.evaluate(() => ({ iframes: document.querySelectorAll('iframe').length, tok: (window.__uk && window.__uk.relayToken) || '-' })), 30000, 'state');
    r.iframes = st.iframes; r.tok = String(st.tok).slice(0, 60);
    await p.evaluate(() => term.clear());
    const t1 = Date.now();
    await p.evaluate((t) => send(t), 'wget -q -O /dev/null http://dl-cdn.alpinelinux.org/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz; echo TSE$?X\r');
    const d = await until(/TSE(\d+)X/, 180000);
    r.dl = d ? Date.now() - t1 : null; r.dlrc = d ? +(/TSE(\d+)X/.exec(d)[1]) : null;
    await p.waitForTimeout(Math.max(0, 30000 - (Date.now() - t1)));
    const s40 = sample(); r.pss40 = s40.total; r.web40 = s40.web; r.anon40 = s40.anon;
  } catch (e) { r.err = String(e && e.message || e).slice(0, 120); err += `${r.mode}#${n}: ${r.err}; `; }
  clearInterval(tick); r.peak = peak;
  await ctx.close().catch(() => {});
  say(`[${TAG}] ${r.mode} Turnstile #${n}: ${JSON.stringify(r)}`);
  out.push(r);
}
const dog = setTimeout(() => { err += 'watchdog; '; finish(); }, 50 * 60000);
for (let i = 1; i <= RUNS; i++) { await run(true, i); await run(false, i); }
clearTimeout(dog);
finish();
function finish() {
  const g = (m, k) => med(out.filter((r) => r.mode === m).map((r) => r[k]));
  const line = (m) => `[${TAG}] ${m} Turnstile (median of ${out.filter((r) => r.mode === m && !r.err).length}/${RUNS}): boot ${g(m, 'boot')} ms; PSS +10 s ${g(m, 'pss10')} MB (web ${g(m, 'web10')}, anon ${g(m, 'anon10')}); +40 s ${g(m, 'pss40')} MB (web ${g(m, 'web40')}); peak ${g(m, 'peak')} MB; 1 MB download ${g(m, 'dl')} ms; iframes ${g(m, 'iframes')}`;
  const dd = (k) => { const a = g('with', k), b = g('without', k); return a != null && b != null ? a - b : '-'; };
  const sum = [
    line('with'), line('without'),
    `[${TAG}] with - without: boot ${dd('boot')} ms, PSS +10 s ${dd('pss10')} MB, +40 s ${dd('pss40')} MB, peak ${dd('peak')} MB, download ${dd('dl')} ms (lower is better)`,
    `[${TAG}] relay token: with = ${[...new Set(out.filter((r) => r.mode === 'with').map((r) => r.tok))].join(' | ')}; without = ${[...new Set(out.filter((r) => r.mode === 'without').map((r) => r.tok))].join(' | ')}`,
    `[${TAG}] download rc: ${out.map((r) => r.dlrc).join(',')}`,
    `[${TAG}] ${(dd('pss10') !== '-' && dd('pss10') <= 30) ? 'OK' : 'FAIL'} TS-FIX goal: Turnstile costs <= 30 MB at +10 s (${dd('pss10')} MB); ${(g('without', 'boot') != null && g('without', 'boot') < 5000) ? 'OK' : 'FAIL'} blocked script boot < 5 s (${g('without', 'boot')} ms)`,
    `[${TAG}] ${err ? 'ERROR: ' + err.slice(0, 300) : 'OK all runs finished'}`,
  ].join('\n');
  fs.writeFileSync('ts-mem-summary.txt', sum + '\n');
  fs.writeFileSync('ts-mem.json', JSON.stringify(out));
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(out.length && !err ? 0 : 1);
}
