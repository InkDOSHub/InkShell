// Items R1 + R2 + R3 + R4 (R4: the WebSocket needs a short token from POST /token after Turnstile; raw checks run on the CI
// test Worker `wisp-ci` = same relay/worker.js with Cloudflare's always-pass Turnstile test secret and ONLY_HOSTS, R4 refusals on
// the production Worker; the page must fall back to anura when Turnstile cannot run) (R3: port allowlist 80/443/22/9418, 300 opens/min (MAX_OPENS) and 2 GB per session; R2: Cloudflare-hosted hosts fall back to anura per stream inside the Worker): our own Wisp relay (relay/worker.js on Cloudflare Workers). One job, WebKit.
// 1. raw Wisp client (node `ws`, Origin http://localhost), one stream, the same ~25 MB Alpine apk as N3 -> MB/s
// 2. locks: no Origin, foreign Origin, 127.0.0.1, 169.254.x, localhost, port 25, UDP stream -> refused; a Cloudflare-hosted host -> fast CLOSE
// 3. guest `wget` in the page through the CI Worker -> MB/s
// Only our own relay decides (item R1-RELAY-TEST). Since BOOT-4G the page waits 1.2 s for our relay and then starts with the public
// ones; in CI the token takes longer, so every "through the CI Worker" number was anura's (about 40 MB/s) or mercurywork's (0.48).
// Here the page waits 15 s, and the two public relays are local ones that refuse every stream and count them: 0 = the guest's
// traffic went through ours. What still needs a real public relay (a Cloudflare-hosted host, inside the Worker) is INFO when that
// relay does not answer, FAIL when our Worker itself refuses.
// usage: BROWSER=webkit node tests/r1-relay.mjs   (RELAY=wss://..., WGET_CAP=300)
import { chromium, webkit } from 'playwright';
import WebSocket, { WebSocketServer } from 'ws';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const PROD = process.env.RELAY || 'wss://wisp.feitores-varanda-0a.workers.dev/';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/'; // R4: dummy Turnstile secret, ONLY_HOSTS
const DUMMY = 'XXXX.DUMMY.TOKEN.XXXX', TSK_PASS = '1x00000000000000000000BB'; // Cloudflare's documented test response / invisible always-pass sitekey
const httpsOf = (u) => u.replace(/^wss:/, 'https:').replace(/\/?$/, '/');
async function getToken(relay, ttl, origin = 'http://localhost', response = DUMMY) { // -> { status, token }
  try {
    const r = await fetch(httpsOf(relay) + 'token', { method: 'POST', headers: { Origin: origin, 'content-type': 'text/plain' }, body: JSON.stringify({ response, ...(ttl ? { ttl } : {}) }) });
    const j = r.ok ? await r.json() : null; return { status: r.status, token: j && j.token };
  } catch (e) { return { status: 'err ' + e.message }; }
}
let tok = null, tokAt = 0;
async function ciUrl() { if (!tok || Date.now() - tokAt > 480000) { tok = (await getToken(CI_RELAY)).token; tokAt = Date.now(); } return CI_RELAY + '?t=' + tok; }
let RELAY = CI_RELAY; // raw checks below: wisp() uses the CI Worker with a fresh token unless a URL is given
const CAP = +(process.env.WGET_CAP || 300), PORT = 8131;
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const root = process.cwd();
// test only, in whichever page script holds the line: a longer wait for our relay, local stand-ins for the public ones
const SWAPS = [
  ['NET_WAIT_MS = 1200', 'NET_WAIT_MS = 15000'],
  ["ANURA_WISP = 'wss://anura.pro/'", `ANURA_WISP = 'ws://localhost:${PORT + 1}/'`],
  ["PUBLIC_WISP = 'wss://wisp.mercurywork.shop/v86/'", `PUBLIC_WISP = 'ws://localhost:${PORT + 2}/'`],
];
const swapped = new Map(); // served file -> its changed text
for (const [from, to] of SWAPS) {
  const has = fs.readdirSync(root).filter((f) => f.endsWith('.js') && fs.readFileSync(path.join(root, f), 'utf8').includes(from));
  const text = has.length === 1 && (swapped.get(has[0]) || fs.readFileSync(path.join(root, has[0]), 'utf8'));
  if (!text || text.split(from).length !== 2) throw new Error('not found exactly once in the page scripts: ' + from);
  swapped.set(has[0], text.replace(from, () => to));
}
let publicStreams = 0; // streams the page gave to a public relay (the probe opens none)
for (const port of [PORT + 1, PORT + 2])
  new WebSocketServer({ port }).on('connection', (ws) => {
    ws.on('error', () => {});
    ws.send(Buffer.from([3, 0, 0, 0, 0, 128, 0, 0, 0])); // CONTINUE: ready
    ws.on('message', (d) => {
      const m = Buffer.from(d);
      if (m[0] !== 1) return;
      if (m.subarray(8).toString('latin1') !== 'localhost') publicStreams++; // localhost: relaymux.js asks if the relay is alive
      ws.send(Buffer.concat([Buffer.from([4]), m.subarray(1, 5), Buffer.from([0x48])]));
    });
  });
const srv = http.createServer((req, res) => { // Range answers: the SDK loads alpine.erofs with Range requests
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const mine = swapped.get(path.relative(root, p));
  if (mine) { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); res.end(mine); return; }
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
const info = (s) => { rows.push('INFO ' + s); say('INFO ' + s); };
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
say(`file ${FILE.name} ${FILE.size} B, relay ${CI_RELAY} (raw, token), R4 refusals on ${PROD}`);

const connectPkt = (id, kind, host, port) => { const h = Buffer.from(host), c = Buffer.alloc(8 + h.length); c[0] = 1; c.writeUInt32LE(id, 1); c[5] = kind; c.writeUInt16LE(port, 6); h.copy(c, 8); return c; };
// one relay session: connect with `origin` (null = none); optional CONNECT; resolves { status, closed: reason|null, ms, bytes, mbs }
async function wisp(origin, conn, wantBytes, url, cap = CAP) {
  const target = url || await ciUrl();
  return new Promise((resolve) => {
    const t00 = performance.now();
    let ws, up = false, done = false, t0 = 0, tl = 0, bytes = 0, hdr = Buffer.alloc(0), status = null;
    const fin = (o) => { if (done) return; done = true; clearTimeout(tm); try { ws.terminate(); } catch (e) {} resolve({ status, bytes, ms: tl - t0, wall: performance.now() - t00, ...o }); };
    const tm = setTimeout(() => fin({ err: 'timeout' }), cap * 1000);
    ws = new WebSocket(target, origin ? { headers: { Origin: origin } } : {});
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
  // ---- 0. R4 tokens ----
  const t0k = await getToken(CI_RELAY);
  const hp = await wisp('http://localhost', null, 0, CI_RELAY + '?t=' + t0k.token);
  row(t0k.status === 200 && !!hp.opened, 'R4 happy path (CI Worker): /token with the test Turnstile response -> token opens the relay', '/token HTTP ' + t0k.status + (hp.status ? ', ws HTTP ' + hp.status : ''));
  const pt = await getToken(PROD);
  row(pt.status === 403, 'R4 refuse: production /token rejects the test Turnstile response (real secret)', 'HTTP ' + pt.status);
  const fo = await getToken(CI_RELAY, 0, 'https://evil.example');
  row(fo.status === 403, 'R4 refuse: /token from a foreign Origin', 'HTTP ' + fo.status);
  for (const [name, origin, q] of [['no token (Hub Origin)', 'https://hub.inkdos.workers.dev', ''], ['forged Origin, curl-style, no token', 'https://inkdoshub.github.io', ''], ['garbage token', 'https://hub.inkdos.workers.dev', '?t=garbage'], ['forged signature', 'https://hub.inkdos.workers.dev', '?t=' + (Math.floor(Date.now() / 1000) + 300) + '.' + 'A'.repeat(43)], ['CI token on production (other key)', 'https://hub.inkdos.workers.dev', '?t=' + t0k.token]]) {
    const x = await wisp(origin, null, 0, PROD + q);
    row(x.refused && x.status === 401, 'R4 refuse: production, ' + name, 'HTTP ' + x.status);
  }
  const short = await getToken(CI_RELAY, 5);
  await new Promise((r) => setTimeout(r, 7000));
  const ex = await wisp('http://localhost', null, 0, CI_RELAY + '?t=' + short.token);
  row(short.token && ex.refused && ex.status === 401, 'R4 refuse: expired token (ttl 5 s, used after 7 s)', 'HTTP ' + ex.status);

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
  // SEC-DNS: names that resolve to private addresses, odd spellings and a disallowed port must all get CLOSE 0x48 from the live
  // Worker. On wisp-ci ONLY_HOSTS refuses every other host with the same 0x48 before connect(), so the layer that refuses cannot be
  // told apart here (tests/relay-fallback.mjs shows it per case, with stand-ins).
  for (const host of ['127.0.0.1.nip.io', '10.0.0.1.sslip.io', 'localtest.me', 'localhost.', '[::ffff:127.0.0.1]', '::ffff:7f00:1',
    '2130706433', '0x7f000001', '0177.0.0.1', '0x7f.1', '127。0。0。1', '１２７.０.０.１', 'ⓛocalhost', 'evil.com@127.0.0.1', '8.8.8.8:8080',
    'localhost:22', '0:0:0:0:0:0:0:1', '64:ff9b::7f00:1', '2002:7f00:1::1']) { // SEC-FUZZ classes
    const [h, port] = host === '8.8.8.8:8080' ? ['8.8.8.8', 8080] : [host, 80];
    const x = await wisp('http://localhost', { host: h, port, get: '/' }, 1);
    row(x.closed === 0x48 && !x.ok, `SEC-DNS CONNECT ${host} refused (layer not told apart on wisp-ci: ONLY_HOSTS)`,
      'CLOSE 0x' + (x.closed || 0).toString(16) + ' in ' + Math.round(x.wall) + ' ms');
  }
  // SEC6/SEC-DNS: the Worker opens the public relays with the terminal's own origin: does anura take it (its CONTINUE on stream 0)?
  const anuraTakes = (origin) => new Promise((res) => {
    const t0 = Date.now(), ws = new WebSocket('wss://anura.pro/', { headers: { Origin: origin } });
    const done = (r) => { try { ws.terminate(); } catch (e) {} res({ r, ms: Date.now() - t0 }); };
    ws.on('message', (d) => done(Buffer.from(d)[0] === 3 ? 'accepted' : 'other'));
    ws.on('unexpected-response', (_q, r) => done('HTTP ' + r.statusCode));
    ws.on('error', (e) => done('error ' + e.message));
    setTimeout(() => done('timeout'), 8000);
  });
  const at = [];
  for (let i = 0; i < 3 && !at.some((x) => x.r === 'accepted'); i++) at.push(await anuraTakes('https://inkterminal.github.io'));
  row(at.some((x) => x.r === 'accepted'), 'anura accepts Origin https://inkterminal.github.io (the Worker sends it)',
    at.map((x) => `${x.r} ${x.ms} ms`).join(' / '));
  // R2: a Cloudflare-hosted host (server: cloudflare) used to get CLOSE 0x42; now the Worker forwards that stream through a public relay
  const cfTry = async () => { // up to 3 tries; `ours`: the Worker refused by itself (a lock, or 0x42 before it could have tried a public relay twice)
    let x;
    for (let i = 0; i < 3; i++) {
      x = await wisp('http://localhost', { host: 'www.cloudflare.com', port: 80, get: '/cdn-cgi/trace' }, 100, null, 30);
      if (x.ok) break;
    }
    return { ...x, ours: !x.ok && (x.closed === 0x48 || (x.closed === 0x42 && x.wall < 400)) };
  };
  const cf = await cfTry();
  const cfWhat = 'R2 Cloudflare-hosted host (www.cloudflare.com:80) answers an HTTP GET (was CLOSE 0x42)';
  const cfHow = `${cf.bytes} body B in ${Math.round(cf.wall)} ms close=${cf.closed == null ? 'none' : '0x' + cf.closed.toString(16)} ${cf.err || ''} [${TAG} runner]`;
  if (cf.ok || cf.ours) row(cf.ok, cfWhat, cfHow);
  else info('the public relays behind our Worker did not answer, not decided: ' + cfWhat + ' ' + cfHow);
  const cfx = await wisp('http://localhost', { host: 'www.cloudflare.com', port: 25 });
  row(cfx.closed === 0x48, 'R2 lock before fallback: Cloudflare host on port 25 still refused', 'CLOSE 0x' + (cfx.closed || 0).toString(16));
  const cfp = await wisp('http://localhost', { host: '127.0.0.1', port: 80, get: '/' }, 1);
  row(cfp.closed === 0x48, 'R2 lock before fallback: 127.0.0.1 with data still refused', 'CLOSE 0x' + (cfp.closed || 0).toString(16));

  // R3: port allowlist and stream-open rate limit (no network needed for the rate check: refused CONNECTs count too)
  const p8 = await wisp('http://localhost', { host: '8.8.8.8', port: 8080 });
  row(p8.closed === 0x48, 'R3 port 8080 refused (allowlist 80/443/22/9418)', 'CLOSE 0x' + (p8.closed || 0).toString(16) + ' lock before fallback');
  const u443 = await ciUrl();
  const p443 = await new Promise((resolve) => { // CONNECT dl-cdn:443: expect the stream's own CONTINUE (opened) and no CLOSE within 3 s
    const w = new WebSocket(u443, { headers: { Origin: 'http://localhost' } }); let up = false, cl = null, cont1 = false;
    const t = setTimeout(() => { try { w.terminate(); } catch (e) {} resolve({ cl, cont1 }); }, 3000 + 2000);
    w.on('error', () => {}); w.on('message', (d) => { const m = Buffer.from(d); if (m[0] === 3 && !up) { up = true; w.send(connectPkt(1, 1, HOST, 443)); } else if (m[0] === 3 && m.readUInt32LE(1) === 1) cont1 = true; else if (m[0] === 4) cl = m[5]; });
  });
  row(p443.cont1 && p443.cl == null, 'R3 port 443 allowed (stream opens, no CLOSE)', `cont=${p443.cont1} close=${p443.cl}`);
  const rateOnce = async () => { const ur = await ciUrl(); return new Promise((resolve) => {
    const w = new WebSocket(ur, { headers: { Origin: 'http://localhost' } }); const got = { _info: '' }; let up = false, nmsg = 0;
    const t = setTimeout(() => { got._info += ' timeout msgs=' + nmsg; try { w.terminate(); } catch (e) {} resolve(got); }, 10000);
    w.on('error', (e) => { got._info += ' err ' + e.message; });
    w.on('close', (c) => { got._info += ' close ' + c; });
    w.on('message', (d) => { nmsg++; const m = Buffer.from(d); if (m[0] === 3 && !up) { up = true; for (let i = 1; i <= 310; i++) w.send(connectPkt(i, 1, '127.0.0.1', 80)); } else if (m[0] === 4) { got[m.readUInt32LE(1)] = m[5]; if (Object.keys(got).length >= 311) { clearTimeout(t); try { w.terminate(); } catch (e) {} resolve(got); } } });
  }); };
  let rate = await rateOnce();
  if (Object.keys(rate).length < 2) { say('rate test retry: ' + rate._info); rate = await rateOnce(); }
  const n48 = Object.values(rate).filter((x) => x === 0x48).length, n49 = Object.values(rate).filter((x) => x === 0x49).length;
  row(n48 === 300 && n49 === 10, 'R3 stream-rate limit: 310 CONNECTs in one session -> 300 refused by lock (0x48), 10 by rate (0x49) (MAX_OPENS 300, RELAY-LIMITS 20/12)', `0x48=${n48} 0x49=${n49} ${rate._info || ''}`);

  // ---- 3a. R4 page fallback: Turnstile blocked -> own relay dropped, anura/mercurywork as before, terminal works ----
  {
    const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1200, height: 800 } }); // in WebKit a service worker's requests pass by the route below
    await c.route(/challenges\.cloudflare\.com/, (r) => r.abort());
    const q = await c.newPage();
    await q.goto(`http://localhost:${PORT}/index.html?engine=unkernel&mem=384`);
    await q.evaluate(() => { if (!w) $('start').click(); });
    await q.waitForFunction(() => window.__uk && window.__uk.relay, null, { timeout: 60000 }).catch(() => {});
    const fb = await q.evaluate(() => ({ relay: window.__uk && window.__uk.relay, tok: window.__uk && window.__uk.relayToken }));
    const qt = () => q.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
    let up = false; for (let i = 0; i < 720 && !up; i++) { up = /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await qt()); if (!up) await q.waitForTimeout(250); }
    row(fb.relay === `ws://localhost:${PORT + 1}/` && /^fail/.test(fb.tok || '') && up, 'R4 page fallback: Turnstile blocked -> next relay, prompt OK', `relay=${fb.relay} token=${(fb.tok || '').slice(0, 50)} prompt=${up}`);
    await c.close();
  }
  // ---- 3b. real Turnstile (production sitekey) in headless CI: information only ----
  {
    const c = await browser.newContext(); const q = await c.newPage();
    await q.goto(`http://localhost:${PORT}/index.html?engine=unkernel&mem=384`);
    await q.evaluate(() => { if (!w) $('start').click(); });
    await q.waitForFunction(() => window.__uk && window.__uk.relay, null, { timeout: 60000 }).catch(() => {});
    const re = await q.evaluate(() => ({ relay: window.__uk && window.__uk.relay, tok: window.__uk && window.__uk.relayToken }));
    info(`R4 real Turnstile (prod sitekey) in headless ${TAG}: token=${(re.tok || 'none').slice(0, 50)} relay=${re.relay}`);
    await c.close();
  }

  // ---- 3. guest wget, page with the CI Worker (?wisp=) and the always-pass test sitekey (?tsk=): the R4 page happy path ----
  RELAY = CI_RELAY;
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); return null; } await p.waitForTimeout(250); } };
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&mem=384&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
  await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).catch(() => {});
  await p.waitForTimeout(5000);
  guestRelay = await p.evaluate(() => (window.__uk && window.__uk.relay) || null);
  const skipped = await p.evaluate(() => (window.__uk && window.__uk.relaySkipped) || []);
  const gtok = await p.evaluate(() => (window.__uk && window.__uk.relayToken) || null);
  row(guestRelay === RELAY && gtok === 'ok', 'R4 page happy path: Turnstile (test sitekey) -> /token -> relay with ?t=', `relay=${guestRelay} token=${gtok} skipped=${skipped.length}`);
  publicStreams = 0;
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
  row(gr.length === 3, 'guest wget via the CI Worker with a token, 3 reps', `median ${f2(guestMbs)} MB/s (${gr.map(f2).join(' / ')}) [${TAG}] (baseline 0.5; gain wanted >= 1.0)`);
  const nowOn = await p.evaluate(() => window.__uk.relay);
  row(publicStreams === 0 && nowOn === RELAY, 'the downloads went through our relay', `relay=${nowOn}, ${publicStreams} streams at the public relays`);
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `echo r2x-a; timeout 60 wget -q -O /tmp/cf.txt http://www.cloudflare.com/cdn-cgi/trace; echo r2x-rc=$?; grep -c '^h=www.cloudflare.com' /tmp/cf.txt; echo r2x-end\r`);
  // wait for the result itself: the terminal's echo of the typed line already holds 'r2x-end' and a newline (rc=undefined, seen 26/12)
  const s2 = await until(/r2x-rc=\d+\s*\n\d+\s*\n/, 90000);
  const rc2 = s2 ? (/r2x-rc=(\d+)\s*\n(\d+)/.exec(s2.slice(s2.lastIndexOf('r2x-a'))) || []) : [];
  const cfOk = rc2[1] === '0' && rc2[2] === '1';
  if (!cfOk && !(await cfTry()).ok) info('the public relays behind our Worker do not answer now, not decided: R2 guest wget of http://www.cloudflare.com/cdn-cgi/trace');
  else row(cfOk, 'R2 guest wget of http://www.cloudflare.com/cdn-cgi/trace (Cloudflare-hosted)', `rc=${rc2[1]} match=${rc2[2]} [${TAG}]`);
  await ctx.close();
} catch (e) { row(false, 'test crashed', String(e && e.message || e).slice(0, 100)); }
await browser.close().catch(() => {}); srv.close();
const gain = guestMbs != null && guestMbs >= 1.0;
// The limit is a broken relay, not a slow runner: medians of 13 CI runs on 20-22/12 were 7.7 to 20.5 MB/s raw, and the guest through
// our relay gets about 10 (its earlier 30 to 40 were anura's). mercurywork, the slow public one, gives 0.48.
const MIN_MBS = 5;
row(rawMbs != null && rawMbs >= MIN_MBS, `R4 speed: raw at least ${MIN_MBS} MB/s`, `${f2(rawMbs)} MB/s`);
row(guestMbs != null && guestMbs >= MIN_MBS, `R4 speed: guest wget at least ${MIN_MBS} MB/s`, `${f2(guestMbs)} MB/s`);
const bad = rows.filter((r) => r.startsWith('FAIL')).length;
const sum = ['=== SUMMARY ===', `[${TAG} ${ver}] ${FILE.name} ${(FILE.size / 1048576).toFixed(1)} MB via ${RELAY}`, ...rows.filter((r) => !/ CONNECT |lock before fallback|Origin refused|Hub and Pages|R4 refuse/.test(r)).map((r) => r.slice(0, 150)), `${rows.filter((r) => / CONNECT |lock before fallback|Origin refused|Hub and Pages|R4 refuse/.test(r) && r.startsWith('OK')).length}/${rows.filter((r) => / CONNECT |lock before fallback|Origin refused|Hub and Pages|R4 refuse/.test(r)).length} refused CONNECTs/locks/Origins/R4 refusals OK (127.0.0.1, 169.254, 10.x, CGNAT, localhost, port 25, UDP, Origins, no/forged/garbage/expired token)`,
  `raw ${f2(rawMbs)} MB/s | guest ${f2(guestMbs)} MB/s | gain vs 0.5 baseline: ${gain ? 'YES (>=2x)' : 'NO'} | ${rows.length - bad}/${rows.length} OK`];
const out = sum.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + out + '\n```\n');
process.exit(bad || !gain ? 1 : 0);

