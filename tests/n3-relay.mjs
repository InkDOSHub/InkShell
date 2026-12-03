// (run 1)
// Item N3 (measure only): is the ~0.5 MB/s guest download limit the RELAY or OUR CLIENT (SDK Wisp/TCP + guest)?
// One job, WebKit, same runner, INTERLEAVED: for each round (3) every cell is run once, the order rotated per round.
// Cells: relay {wisp.mercurywork.shop (default), anura.pro} x wispcopy {0,1} = the real page, guest `wget -O /dev/null` of one ~25 MB
// Alpine apk over plain http (found in the live APKINDEX). Controls per round, from the runner without browser or guest: a raw Wisp
// client in node (one WebSocket, one stream, same file) through each relay, and a direct curl (upper bound).
// usage: BROWSER=webkit node tests/n3-relay.mjs      (REPS=3, WGET_CAP=300, BUDGET_MIN=40)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const REPS = +(process.env.REPS || 3), CAP = +(process.env.WGET_CAP || 300), BUDGET = +(process.env.BUDGET_MIN || 40) * 60000;
const PORT = 8130;
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  // the unkernel SDK fetches alpine.erofs with Range requests (round 1 failed: "server does not support Range requests")
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
const BASE = `http://localhost:${PORT}/index.html`;
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const T0 = Date.now();

// relays: only URLs we have measured (mercurywork = the page default; anura.pro measured in N2; wisp.run, wisp.rhw.one and the Hub did not answer in N2)
const RELAYS = [['mercurywork', 'wss://wisp.mercurywork.shop/v86/'], ['anura', 'wss://anura.pro/']];

// ---- the file: first apk of 24-27 MB in the live Alpine main APKINDEX ----
let FILE = null;
try {
  const idx = execSync('curl -sS -m 60 http://dl-cdn.alpinelinux.org/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz | tar xzO APKINDEX', { encoding: 'utf8', maxBuffer: 1 << 26 });
  const c = [];
  for (const b of idx.split('\n\n')) {
    const g = (k) => (new RegExp('^' + k + ':(.*)$', 'm').exec(b) || [])[1];
    const s = +g('S'); if (s >= 24e6 && s <= 27e6) c.push({ name: g('P') + '-' + g('V') + '.apk', size: s });
  }
  c.sort((a, b) => (a.name < b.name ? -1 : 1)); FILE = c[0] || null;
} catch (e) { say('APKINDEX failed: ' + e.message); }
if (!FILE) { say('=== SUMMARY ===\nFAIL: no ~25 MB apk found'); process.exit(1); }
const HOST = 'dl-cdn.alpinelinux.org', PATHN = '/alpine/latest-stable/main/x86_64/' + FILE.name, URL_ = `http://${HOST}${PATHN}`;
say(`file ${FILE.name} ${FILE.size} B`);

// ---- raw control: node Wisp client (one WebSocket, one TCP stream, GET of the file), no browser, no guest ----
function rawWisp(relay) {
  return new Promise((resolve) => {
    let ws, t0 = 0, tl = 0, bytes = 0, up = false, done = false, hdr = Buffer.alloc(0);
    const fin = (err) => { if (done) return; done = true; clearTimeout(tm); try { ws.close(); } catch (e) {} resolve({ bytes, ms: tl - t0, err, ok: !err && bytes >= FILE.size * 0.98 }); };
    const tm = setTimeout(() => fin('timeout'), CAP * 1000);
    try { ws = new WebSocket(relay); } catch (e) { clearTimeout(tm); resolve({ err: 'ctor ' + e.message }); return; }
    ws.binaryType = 'arraybuffer';
    ws.onerror = () => fin('ws error');
    ws.onclose = () => fin(bytes >= FILE.size * 0.98 ? null : 'closed early');
    ws.onmessage = (e) => {
      const m = Buffer.from(e.data), t = performance.now();
      if (m[0] === 3 && !up) {
        up = true;
        const h = Buffer.from(HOST), c = Buffer.alloc(8 + h.length); c[0] = 1; c.writeUInt32LE(1, 1); c[5] = 1; c.writeUInt16LE(80, 6); h.copy(c, 8); ws.send(c);
        const r = Buffer.from(`GET ${PATHN} HTTP/1.1\r\nHost: ${HOST}\r\nConnection: close\r\n\r\n`), d = Buffer.alloc(5 + r.length); d[0] = 2; d.writeUInt32LE(1, 1); r.copy(d, 5); t0 = performance.now(); ws.send(d);
      } else if (m[0] === 2) {
        let body = m.subarray(5);
        if (hdr !== null) { // strip the HTTP header from the byte count
          hdr = Buffer.concat([hdr, body]); const i = hdr.indexOf('\r\n\r\n');
          if (i < 0) return; body = hdr.subarray(i + 4); hdr = null;
        }
        if (body.length) { tl = t; bytes += body.length; }
        if (bytes >= FILE.size) fin(null);
      } else if (m[0] === 4) fin(bytes >= FILE.size * 0.98 ? null : 'closed early');
    };
  });
}
function curlDirect() {
  try {
    const o = execSync(`curl -sS -m ${CAP} -o /dev/null -w '%{size_download} %{time_total}' ${URL_}`, { encoding: 'utf8' }).trim().split(' ');
    return { bytes: +o[0], ms: +o[1] * 1000, ok: +o[0] >= FILE.size * 0.98 };
  } catch (e) { return { err: String(e.message).slice(0, 60) }; }
}

// ---- guest cells ----
async function page(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); return null; } await p.waitForTimeout(250); } };
  const send = (t) => p.evaluate((t) => send(t), t);
  await p.goto(url);
  await p.evaluate(() => { if (!w) $('start').click(); });
  return { ctx, p, text, until, send };
}
let seq = 0;
async function sh(t, cmd, ms) {
  const id = 'q' + (++seq);
  await t.p.evaluate(() => term.clear());
  const t0 = Date.now();
  await t.send(`echo ${id}-a; ${cmd}; echo ${id}-rc=$?\r`);
  const s = await t.until(new RegExp(id + '-rc=\\d+\\s*\\n'), ms);
  const took = Date.now() - t0;
  if (!s) return { out: null, ms: took };
  const b = s.lastIndexOf(id + '-rc=');
  return { out: s, rc: +(/-rc=(\d+)/.exec(s.slice(b)) || [0, -1])[1], ms: took };
}
async function guestCell(browser, relay, wc) {
  const t = await page(browser, BASE + '?engine=unkernel&mem=384&wisp=' + encodeURIComponent(relay) + '&wispcopy=' + wc);
  try {
    if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) return { err: 'no prompt' };
    await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).catch(() => {});
    await t.p.waitForTimeout(5000);
    const wcInfo = await t.p.evaluate(() => { const w = window.__uk && window.__uk.wispcopy; return w ? { on: !!w.on, patched: w.patched | 0, applied: (w.applied || []).length, missed: (w.missed || []).length } : null; });
    const g = await sh(t, `timeout ${CAP} wget -q -O /dev/null ${URL_}`, (CAP + 40) * 1000);
    if (g.out === null) return { err: 'no reply', wcInfo };
    return { ms: g.ms, rc: g.rc, ok: g.rc === 0, mbs: g.rc === 0 ? FILE.size / 1048576 / (g.ms / 1000) : null, wcInfo };
  } catch (e) { return { err: String(e && e.message || e).slice(0, 80) }; } finally { await t.ctx.close().catch(() => {}); }
}

// ---- run, interleaved ----
const R = {}; // key -> [MB/s ...]
const E = {}; // key -> notes
const add = (k, v, note) => { (R[k] = R[k] || []).push(v); if (note) (E[k] = E[k] || []).push(note); say(`[${TAG}] ${k}: ${v == null ? 'FAIL' : v.toFixed(2) + ' MB/s'} ${note || ''}`); };
const mbs = (r) => (r && r.ok && r.ms > 0 ? r.bytes / 1048576 / (r.ms / 1000) : null);
const browser = await (WK ? webkit : chromium).launch(); const ver = browser.version();
const cells = []; for (const [n, u] of RELAYS) for (const wc of [0, 1]) cells.push([`guest ${n} wispcopy=${wc}`, u, wc]);
let stoppedEarly = false;
for (let r = 0; r < REPS && !stoppedEarly; r++) {
  say(`---- round ${r + 1}/${REPS} (${Math.round((Date.now() - T0) / 60000)} min in) ----`);
  const order = cells.map((_, i) => cells[(i + r) % cells.length]); // rotated
  for (const [n, u] of RELAYS) { const x = await rawWisp(u); add(`raw ${n}`, mbs(x), x.err || ''); }
  { const x = curlDirect(); add('curl direct', mbs(x), x.err || ''); }
  for (const [k, u, wc] of order) {
    if (Date.now() - T0 > BUDGET) { stoppedEarly = true; say('budget reached, stop'); break; }
    const x = await guestCell(browser, u, wc);
    add(k, x.mbs == null ? null : x.mbs, (x.err || ('rc ' + x.rc + ' ' + Math.round(x.ms / 1000) + 's')) + (x.wcInfo ? ' wc=' + JSON.stringify(x.wcInfo) : ''));
  }
}
await browser.close().catch(() => {});

// ---- result ----
const med = (a) => { const b = a.filter((x) => x != null).sort((x, y) => x - y); if (!b.length) return null; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const f = (x) => (x == null ? '-' : x.toFixed(2));
const stat = (k) => { const a = (R[k] || []).filter((x) => x != null); return { k, n: a.length, of: (R[k] || []).length, med: med(a), min: a.length ? Math.min(...a) : null, max: a.length ? Math.max(...a) : null }; };
const keys = ['curl direct', ...RELAYS.map(([n]) => 'raw ' + n), ...cells.map((c) => c[0])];
const S = keys.map(stat);
const md = [`### N3 relay vs client [${TAG} ${ver}], ${FILE.name} (${(FILE.size / 1048576).toFixed(1)} MB), ${REPS} reps, interleaved`, '', '| cell | median MB/s | min | max | ok/runs |', '|---|---|---|---|---|'];
for (const s of S) md.push(`| ${s.k} | **${f(s.med)}** | ${f(s.min)} | ${f(s.max)} | ${s.n}/${s.of} |`);
md.push('', 'notes: ' + JSON.stringify(E));
const by = (k) => S.find((s) => s.k === k) || {};
const verdict = RELAYS.map(([n]) => { const rw = by('raw ' + n).med, g0 = by(`guest ${n} wispcopy=0`).med, g1 = by(`guest ${n} wispcopy=1`).med; if (rw == null || g0 == null) return `${n}: n/a`; return `${n}: guest/raw ${(g0 / rw).toFixed(2)}, wispcopy=1 is ${g1 == null ? '-' : (g1 / g0).toFixed(2) + 'x'} of 0 -> ${g0 / rw >= 0.8 ? 'relay-bound' : 'client-bound'}`; });
const sum = ['=== SUMMARY ===', `[${TAG} ${ver}] ${FILE.name} ${(FILE.size / 1048576).toFixed(1)} MB, ${REPS} reps interleaved, MB/s median (min-max) ok/runs${stoppedEarly ? ' [BUDGET STOP]' : ''}`,
  ...S.map((s) => `${s.k}: ${f(s.med)} (${f(s.min)}-${f(s.max)}) ${s.n}/${s.of}`), ...verdict].slice(0, 15);
const out = md.join('\n') + '\n\n' + sum.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close();
process.exit(S.some((s) => s.n > 0) ? 0 : 1);
