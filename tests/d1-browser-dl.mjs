// Item D1 (measure only): would a download through the BROWSER (page fetch) beat the guest's download through the Wisp relay?
// 1. page fetch() of one CORS-open file (PyPI wheel ~34 MB, fallback npm tarball), body streamed and counted, in a clean page and in the
//    booted terminal page (kernel idle); then fully buffered (arrayBuffer) with the web-process PSS delta.
// 2. the same file in the guest over Wisp (default relay, as on the iPad): curl https, MB/s from curl.
// 3. runner curl numbers come from tests/d1-curl.sh (d1-curl.txt, d1-url.txt, d1-url2.txt) and go into the SUMMARY.
// Numbers [CI-WebKit]. usage: BROWSER=webkit node tests/d1-browser-dl.mjs
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8128;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<!doctype html><title>blank</title>'); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const size = fs.statSync(p).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
const BASE = 'http://localhost:8128/index.html';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const rd = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return ''; } };
const URLS = [rd('d1-url.txt'), rd('d1-url2.txt')].filter(Boolean);
if (!URLS.length) { say('FAIL: run tests/d1-curl.sh first (d1-url.txt missing)'); process.exit(1); }

// PSS (MB) of the WebKit web content process(es)
function webPss() {
  let kb = 0;
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[2]) || !/WebProcess|--type=renderer/.test(m[2]) || /^(bwrap|xdg-dbus-proxy)/.test(m[2])) continue;
      try { kb += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) {}
    }
  } catch (e) {}
  return Math.round(kb / 1024);
}
// page-side fetch: mode 'count' = stream and count bytes (nothing kept); 'buf' = arrayBuffer() (what handing the file to the guest needs)
const FETCH = async ([url, mode]) => {
  const t0 = performance.now();
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return { err: 'HTTP ' + r.status };
    let bytes = 0, chunks = 0;
    if (mode === 'buf') { const b = await r.arrayBuffer(); bytes = b.byteLength; chunks = 1; }
    else { const rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; bytes += value.length; chunks++; } }
    const ms = performance.now() - t0;
    return { bytes, chunks, ms, mbs: +((bytes / 1048576) / (ms / 1000)).toFixed(2) };
  } catch (e) { return { err: String(e && e.message || e) }; }
};
async function page(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-2000)); return null; } await p.waitForTimeout(250); } };
  const send = (t) => p.evaluate((t) => send(t), t);
  const t0 = Date.now();
  await p.goto(url);
  await p.evaluate(() => { if (!w) $('start').click(); });
  return { ctx, p, text, until, send, t0 };
}
let seq = 0;
async function sh(t, cmd, ms = 600000) { // one shell line; its output between markers, exit code, ms
  const id = 'q' + (++seq);
  await t.p.evaluate(() => term.clear());
  const t0 = Date.now();
  await t.send(`echo ${id}-a; ${cmd}; echo ${id}-rc=$?\r`);
  const s = await t.until(new RegExp(id + '-rc=\\d+\\s*\\n'), ms);
  const took = Date.now() - t0;
  if (!s) return { out: null, ms: took };
  const a = s.lastIndexOf(id + '-a\n'), b = s.lastIndexOf(id + '-rc=');
  return { out: s.slice(a >= 0 ? a + id.length + 3 : 0, b), rc: +(/-rc=(\d+)/.exec(s.slice(b)) || [0, -1])[1], ms: took };
}

async function boot(browser, q) {
  const t = await page(browser, BASE + '?engine=unkernel' + (/mem=/.test(q) ? '' : '&mem=384') + q);
  if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
  const ready = await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  if (!ready || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
  await t.p.waitForTimeout(4000);
  return t;
}



// ---- run ----
const R = { fetch: [], guest: null, url: null };
const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
// 1a. clean page (a 404 page of the test server, no terminal, no kernel)
let url = null;
try {
  const ctx = await browser.newContext(), p = await ctx.newPage();
  await p.goto('http://localhost:8128/blank.html');
  for (const u of URLS) {
    const probe = await p.evaluate(FETCH, [u, 'count']);
    say(`[${TAG}] clean page fetch(count) ${u.slice(0, 80)}: ${JSON.stringify(probe)}`);
    R.fetch.push({ where: 'clean page, stream+count', u, ...probe });
    if (!probe.err && !url) url = u;
    if (url) break;
  }
  if (url) {
    const p0 = webPss();
    const b = await p.evaluate(FETCH, [url, 'buf']);
    const p1 = webPss();
    R.fetch.push({ where: 'clean page, arrayBuffer', u: url, ...b, pssD: p1 - p0 });
    say(`[${TAG}] clean page fetch(arrayBuffer): ${JSON.stringify(b)} web PSS ${p0} -> ${p1} MB (still held in page)`);
  }
  await ctx.close();
} catch (e) { say('ERROR clean fetch ' + (e && e.stack || e)); }
R.url = url;
// 1b + 2. booted terminal page: fetch with the kernel idle, then the guest over Wisp
if (url) try {
  const t = await page(browser, BASE + '?engine=unkernel&mem=384');
  if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#\u21d2](?: |$)/m, 180000))) throw new Error('no prompt');
  await t.p.waitForTimeout(8000);
  const pb = webPss();
  const f = await t.p.evaluate(FETCH, [url, 'count']);
  R.fetch.push({ where: 'terminal page (kernel idle), stream+count', u: url, ...f, pssD: webPss() - pb });
  say(`[${TAG}] terminal page fetch(count): ${JSON.stringify(f)}`);
  await t.p.waitForTimeout(3000);
  // the guest's `curl` is a shim without TLS/-w and `apk add curl` failed (round 1), so: busybox wget over plain http. Same relay and
  // path as every guest download (apk, N1 stage 8); the file is an Alpine apk (no CORS, so not fetchable by the page) of a similar size.
  const aurl = rd('d1-apk-url.txt');
  const g0 = Date.now();
  const r = await sh(t, `wget -q -O - ${aurl} | wc -c`, 300000);
  const gms = Date.now() - g0, bytes = r.out ? +(/(\d+)\s*$/.exec(r.out.trim()) || [0, 0])[1] : 0;
  R.guest = bytes ? { bytes, s: +(gms / 1000).toFixed(1), mbs: +((bytes / 1048576) / (gms / 1000)).toFixed(2), what: aurl.split('/').pop() } : { err: (r.out || 'no output').trim().slice(-160) };
  const sec = await sh(t, `timeout 60 wget -q -O /dev/null ${url}; echo https-wget-rc=$?`, 90000);
  R.guestHttps = sec.out ? sec.out.trim().replace(/\s+/g, ' ').slice(-80) : 'no output';
  say('guest wget https of the PyPI file: ' + R.guestHttps);
  say(`[${TAG}] guest wget over Wisp: ${JSON.stringify(R.guest)}`);
  await t.ctx.close();
} catch (e) { say('ERROR terminal ' + (e && e.stack || e)); R.guestErr = String(e && e.message || e); }
await browser.close().catch(() => {});

// ---- SUMMARY ----
const f1 = (x) => (x == null ? '-' : x);
const curl = rd('d1-curl.txt').split('\n').filter(Boolean);
const sum = ['=== SUMMARY ==='];
sum.push(`D1 [${TAG} ${ver}] file ${R.url ? R.url.split('/').pop().slice(0, 60) : 'NONE (page fetch failed: CORS?)'}`);
for (const x of R.fetch) sum.push(`page fetch ${x.where}: ${x.err ? 'FAIL ' + x.err : f1(x.mbs) + ' MB/s (' + (x.bytes / 1048576).toFixed(1) + ' MB, ' + Math.round(x.ms) + ' ms)'}${x.pssD != null ? ', web PSS ' + (x.pssD >= 0 ? '+' : '') + x.pssD + ' MB' : ''}`);
sum.push(R.guest && !R.guest.err ? `guest wget http via Wisp (default relay, ${R.guest.what}): ${R.guest.mbs} MB/s (${(R.guest.bytes / 1048576).toFixed(1)} MB in ${R.guest.s} s); https wget: ${R.guestHttps}` : `guest wget via Wisp: FAIL ${R.guest ? R.guest.err : R.guestErr || 'not run'}`);
for (const l of curl.filter((l) => /MB\/s/.test(l))) sum.push('runner curl ' + l.replace(/ \(.*?\)(:)/, '$1').slice(0, 130));
const g = R.guest && R.guest.mbs, pf = R.fetch.find((x) => /terminal/.test(x.where) && x.mbs);
if (g && pf) sum.push(`page fetch / guest Wisp = ${(pf.mbs / g).toFixed(1)}x`);
const out = sum.slice(0, 15).join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### D1 browser download vs Wisp\n```\n' + out + '\n```\n');
srv.close();
process.exit(R.fetch.some((x) => x.mbs) ? 0 : 1);
