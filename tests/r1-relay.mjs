// Items R1 + R2 + R3 (R3: port allowlist 80/443/22/9418, 60 opens/min and 2 GB per session; R2: Cloudflare-hosted hosts fall back to anura per stream inside the Worker): our own Wisp relay (relay/worker.js on Cloudflare Workers). One job, WebKit.
// 1. raw Wisp client (node `ws`, Origin http://localhost), one stream, the same ~25 MB Alpine apk as N3 -> MB/s
// 2. locks: no Origin, foreign Origin, 127.0.0.1, 169.254.x, localhost, port 25, UDP stream -> refused; a Cloudflare-hosted host -> fast CLOSE
// 3. guest `wget` in the page with the DEFAULT relay order (expect info.relay = the own relay) -> MB/s
// usage: BROWSER=webkit node tests/r1-relay.mjs   (RELAY=wss://..., WGET_CAP=300)
import { chromium, webkit } from 'playwright';
import WebSocket from 'ws';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const RELAY = process.env.RELAY || 'wss://wisp.feitores-varanda-0a.workers.dev/';
const CAP = +(process.env.WGET_CAP || 300), PORT = 8131;
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const root = process.cwd();
const srv = http.createServer((req, res) => { // Range answers: the SDK loads alpine.erofs with Range requests
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const rows = [];
const row = (ok, name, extra) => { rows.push((ok ? 'OK   ' : 'FAIL ') + name + (extra ? ' ' + extra : '')); say((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' ' + extra : '')); };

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
if (!FILE) { console.log('=== SUMMARY ===\nFAIL: no ~25 MB apk found'); process.exit(1); }
const HOST = 'dl-cdn.alpinelinux.org', PATHN = '/alpine/latest-stable/main/x86_64/' + FILE.name, URL_ = `http://${HOST}${PATHN}`;
say(`file ${FILE.name} ${FILE.size} B, relay ${RELAY}`);

const connectPkt = (id, kind, host, port) => { const h = Buffer.from(host), c = Buffer.alloc(8 + h.length); c[0] = 1; c.writeUInt32LE(id, 1); c[5] = kind; c.writeUInt16LE(port, 6); h.copy(c, 8); return c; };
// one relay session: connect with `origin` (null = none); optional CONNECT; resolves { status, closed: reason|null, ms, bytes, mbs }
function wisp(origin, conn, wantBytes) {
  return new Promise((resolve) => {
    const t00 = performance.now();
    let ws, up = false, done = false, t0 = 0, tl = 0, bytes = 0, hdr = Buffer.alloc(0), status = null;
    const fin = (o) => { if (done) return; done = true; clearTimeout(tm); try { ws.terminate(); } catch (e) {} resolve({ status, bytes, ms: tl - t0, wall: performance.now() - t00, ...o }); };
    const tm = setTimeout(() => fin({ err: 'timeout' }), CAP * 1000);
    ws = new WebSocket(RELAY, origin ? { headers: { Origin: origin } } : {});
    ws.on('unexpected-response', (_q, r) => { status = r.statusCode; fin({ refused: true }); });
    ws.on('error', (e) => fin({ err: String(e.message).slice(0, 60) }));
    ws.on('close', () => fin({ err: wantBytes && bytes < wantBytes * 0.98 ? 'closed early' : null }));
    ws.on('message', (data) => {
      const m = Buffer.from(data), t = performance.now();
      if (m[0] === 3 && !up) {
        up = true;
        if (!conn) return fin({ opened: true });
        ws.send(connectPkt(1, conn.kind || 1, conn.host, conn.port));
        if (conn.get) { const r = Buffer.from(`GET ${conn.get} HTTP/1.1\r\nHost: ${conn.host}\r\nConnection: close\r\n\r\n`), d = Buffer.alloc(5 + r.length); d[0] = 2; d.writeUInt32LE(1, 1); r.copy(d, 5); t0 = performance.now(); ws.send(d); }
      } else if (m[0] === 2 && m.readUInt32LE(1) === 1) {
        let body = m.subarray(5);
        if (hdr !== null) { hdr = Buffer.concat([hdr, body]); const i = hdr.indexOf('\r\n\r\n'); if (i < 0) return; body = hdr.subarray(i + 4); hdr = null; }
        if (body.length) { tl = t; bytes += body.length; }
        if (wantBytes && bytes >= wantBytes) fin({ ok: true });
      } else if (m[0] === 4 && m.readUInt32LE(1) === 1) fin({ closed: m[5] });
    });
  });
}
const NRAW = Math.max(3, +process.env.RAW_REPS || 3); // R2b: RAW_REPS=5 via env
const mbs = (r) => (r && r.bytes >= FILE.size * 0.98 && r.ms > 0 ? r.bytes / 1048576 / (r.ms / 1000) : null);
const f2 = (x) => (x == null ? 'n/a' : x.toFixed(2));
let rawMbs = null, guestMbs = null, guestRelay = null;
const browser = await (WK ? webkit : chromium).launch(); const ver = browser.version();
try {
  // ---- 1. raw speed ----
  const reps = [];
  for (let i = 0; i < NRAW; i++) { const r = await wisp('http://localhost', { host: HOST, port: 80, get: PATHN }, FILE.size); const v = mbs(r); if (v != null) reps.push(v); }
  rawMbs = reps.length ? reps.slice().sort((a, b) => a - b)[reps.length >> 1] : null; // median of NRAW
  row(rawMbs != null, 'raw Wisp client through the relay (Origin http://localhost), 1 stream, ' + NRAW + ' reps', `median ${f2(rawMbs)} MB/s (${reps.map(f2).join(' / ')}) [${TAG} runner]`);

  // ---- 2. locks ----
  const a = await wisp(null, null);
  row(a.refused && a.status === 403, 'no Origin refused', 'HTTP ' + a.status);
  const b = await wisp('https://evil.example', null);
  row(b.refused && b.status === 403, 'foreign Origin refused', 'HTTP ' + b.status);
  const ok1 = await wisp('https://hub.inkdos.workers.dev', null), ok2 = await wisp('https://inkdoshub.github.io', null);
  row(ok1.opened && ok2.opened, 'Hub and Pages Origins accepted');
  for (const [name, c] of [['127.0.0.1:80', { host: '127.0.0.1', port: 80 }], ['169.254.169.254:80', { host: '169.254.169.254', port: 80 }], ['10.0.0.1:80', { host: '10.0.0.1', port: 80 }], ['100.64.0.1:80', { host: '100.64.0.1', port: 80 }], ['localhost:80', { host: 'localhost', port: 80 }], ['port 25 (8.8.8.8:25)', { host: '8.8.8.8', port: 25 }], ['UDP stream (8.8.8.8:53)', { host: '8.8.8.8', port: 53, kind: 2 }]]) {
    const x = await wisp('http://localhost', c);
    row(x.closed != null && x.wall < 15000, 'CONNECT ' + name + ' refused', 'CLOSE 0x' + (x.closed || 0).toString(16) + ' in ' + Math.round(x.wall) + ' ms');
  }
  // R2: a Cloudflare-hosted host (server: cloudflare) used to get CLOSE 0x42; now the Worker forwards that stream through anura
  const cf = await wisp('http://localhost', { host: 'www.cloudflare.com', port: 80, get: '/cdn-cgi/trace' }, 100);
  row(cf.ok && cf.bytes >= 100, 'R2 Cloudflare-hosted host (www.cloudflare.com:80) answers an HTTP GET (was CLOSE 0x42)', `${cf.bytes} body B in ${Math.round(cf.wall)} ms ${cf.err || ''} [${TAG} runner]`);
  const cfx = await wisp('http://localhost', { host: 'www.cloudflare.com', port: 25 });
  row(cfx.closed === 0x48, 'R2 lock before fallback: Cloudflare host on port 25 still refused', 'CLOSE 0x' + (cfx.closed || 0).toString(16));
  const cfp = await wisp('http://localhost', { host: '127.0.0.1', port: 80, get: '/' }, 1);
  row(cfp.closed === 0x48, 'R2 lock before fallback: 127.0.0.1 with data still refused', 'CLOSE 0x' + (cfp.closed || 0).toString(16));

  // R3: port allowlist and stream-open rate limit (no network needed for the rate check: refused CONNECTs count too)
  const p8 = await wisp('http://localhost', { host: '8.8.8.8', port: 8080 });
  row(p8.closed === 0x48, 'R3 port 8080 refused (allowlist 80/443/22/9418)', 'CLOSE 0x' + (p8.closed || 0).toString(16) + ' lock before fallback');
  const p443 = await new Promise((resolve) => { // CONNECT dl-cdn:443: expect the stream's own CONTINUE (opened) and no CLOSE within 3 s
    const w = new WebSocket(RELAY, { headers: { Origin: 'http://localhost' } }); let up = false, cl = null, cont1 = false;
    const t = setTimeout(() => { try { w.terminate(); } catch (e) {} resolve({ cl, cont1 }); }, 3000 + 2000);
    w.on('error', () => {}); w.on('message', (d) => { const m = Buffer.from(d); if (m[0] === 3 && !up) { up = true; w.send(connectPkt(1, 1, HOST, 443)); } else if (m[0] === 3 && m.readUInt32LE(1) === 1) cont1 = true; else if (m[0] === 4) cl = m[5]; });
  });
  row(p443.cont1 && p443.cl == null, 'R3 port 443 allowed (stream opens, no CLOSE)', `cont=${p443.cont1} close=${p443.cl}`);
  const rateOnce = () => new Promise((resolve) => {
    const w = new WebSocket(RELAY, { headers: { Origin: 'http://localhost' } }); const got = { _info: '' }; let up = false, nmsg = 0;
    const t = setTimeout(() => { got._info += ' timeout msgs=' + nmsg; try { w.terminate(); } catch (e) {} resolve(got); }, 10000);
    w.on('error', (e) => { got._info += ' err ' + e.message; });
    w.on('close', (c) => { got._info += ' close ' + c; });
    w.on('message', (d) => { nmsg++; const m = Buffer.from(d); if (m[0] === 3 && !up) { up = true; for (let i = 1; i <= 70; i++) w.send(connectPkt(i, 1, '127.0.0.1', 80)); } else if (m[0] === 4) { got[m.readUInt32LE(1)] = m[5]; if (Object.keys(got).length >= 71) { clearTimeout(t); try { w.terminate(); } catch (e) {} resolve(got); } } });
  });
  let rate = await rateOnce();
  if (Object.keys(rate).length < 2) { say('rate test retry: ' + rate._info); rate = await rateOnce(); }
  const n48 = Object.values(rate).filter((x) => x === 0x48).length, n49 = Object.values(rate).filter((x) => x === 0x49).length;
  row(n48 === 60 && n49 === 10, 'R3 stream-rate limit: 70 CONNECTs in one session -> 60 refused by lock (0x48), 10 by rate (0x49)', `0x48=${n48} 0x49=${n49} ${rate._info || ''}`);

  // ---- 3. guest wget with the default relay order ----
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); return null; } await p.waitForTimeout(250); } };
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&mem=384`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
  await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).catch(() => {});
  await p.waitForTimeout(5000);
  guestRelay = await p.evaluate(() => (window.__uk && window.__uk.relay) || null);
  const skipped = await p.evaluate(() => (window.__uk && window.__uk.relaySkipped) || []);
  row(guestRelay === RELAY, 'page default order uses the own relay first', `relay=${guestRelay} skipped=${skipped.length}`);
  const gr = [];
  for (let i = 0; i < 3; i++) {
    const id = 'r1x' + i;
    await p.evaluate(() => term.clear());
    const t0 = Date.now();
    await p.evaluate((t) => send(t), `echo ${id}-a; timeout ${CAP} wget -q -O /dev/null ${URL_}; echo ${id}-rc=$?\r`);
    const s = await until(new RegExp(id + '-rc=\\d+\\s*\\n'), (CAP + 40) * 1000);
    const ms = Date.now() - t0;
    const rc = s ? +(/-rc=(\d+)/.exec(s.slice(s.lastIndexOf(id + '-rc='))) || [0, -1])[1] : -1;
    if (rc === 0) gr.push(FILE.size / 1048576 / (ms / 1000));
  }
  guestMbs = gr.length ? gr.slice().sort((a, b) => a - b)[gr.length >> 1] : null;
  row(gr.length === 3, 'guest wget, default relay order, 3 reps', `median ${f2(guestMbs)} MB/s (${gr.map(f2).join(' / ')}) [${TAG}] (baseline 0.5; gain wanted >= 1.0)`);
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `echo r2x-a; timeout 60 wget -q -O /tmp/cf.txt http://www.cloudflare.com/cdn-cgi/trace; echo r2x-rc=$?; grep -c '^h=www.cloudflare.com' /tmp/cf.txt; echo r2x-end\r`);
  const s2 = await until(/r2x-end\s*\n/, 90000);
  const rc2 = s2 ? (/r2x-rc=(\d+)\s*\n(\d+)/.exec(s2.slice(s2.lastIndexOf('r2x-a'))) || []) : [];
  row(rc2[1] === '0' && rc2[2] === '1', 'R2 guest wget of http://www.cloudflare.com/cdn-cgi/trace (Cloudflare-hosted)', `rc=${rc2[1]} match=${rc2[2]} [${TAG}]`);
  await ctx.close();
} catch (e) { row(false, 'test crashed', String(e && e.message || e).slice(0, 100)); }
await browser.close().catch(() => {}); srv.close();
const gain = guestMbs != null && guestMbs >= 1.0;
row(rawMbs != null && rawMbs >= 12.3 * 0.8, 'R3 speed: raw within 20% of R2 (12.3 MB/s; R1 17.4)', `${f2(rawMbs)} MB/s`);
row(guestMbs != null && guestMbs >= 12.0 * 0.8, 'R3 speed: guest wget within 20% of R2 (12.0 MB/s; R1 16.8)', `${f2(guestMbs)} MB/s`);
const bad = rows.filter((r) => r.startsWith('FAIL')).length;
const sum = ['=== SUMMARY ===', `[${TAG} ${ver}] ${FILE.name} ${(FILE.size / 1048576).toFixed(1)} MB via ${RELAY}`, ...rows.filter((r) => !/ CONNECT |lock before fallback|Origin refused|Hub and Pages/.test(r)).map((r) => r.slice(0, 150)), `${rows.filter((r) => / CONNECT |lock before fallback|Origin refused|Hub and Pages/.test(r) && r.startsWith('OK')).length}/${rows.filter((r) => / CONNECT |lock before fallback|Origin refused|Hub and Pages/.test(r)).length} refused CONNECTs/locks/Origins OK (127.0.0.1, 169.254, 10.x, CGNAT, localhost, port 25, UDP, Origins)`,
  `raw ${f2(rawMbs)} MB/s | guest ${f2(guestMbs)} MB/s | gain vs 0.5 baseline: ${gain ? 'YES (>=2x)' : 'NO'} | ${rows.length - bad}/${rows.length} OK`].slice(0, 15);
const out = sum.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + out + '\n```\n');
process.exit(bad || !gain ? 1 : 0);

