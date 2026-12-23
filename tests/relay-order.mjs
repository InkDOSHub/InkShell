// Item APK-SLOW: with its own relay late (BOOT-4G) the page gives the SDK two public relays. The SDK raced them, so the slow one
// (about 0.5 MB/s against 36) carried the whole session about half the time: "apk add gzdoom freedoom" 350 s instead of 30 s.
// The list must be an order. One boot, Turnstile answers 3 s late, two local Wisp relays stand in for the two public ones (FIRST answers its
// handshake 400 ms later than SECOND). Between steps the sessions are closed, so the SDK connects again:
//   0 FIRST is down from the start: SECOND   A FIRST answers: FIRST carries it   B after a closed session: FIRST again   C FIRST refuses: SECOND at once
//   D FIRST hangs: SECOND within 8 s   E FIRST is back: FIRST again
//   F FIRST dies in the middle of a download: the guest's wget fails at once (no wait), the next one goes through SECOND
//   H FIRST answers after 4 s: SECOND won, and FIRST's late session is closed (one session per page at the relays)
//   I no relay at all (refused; silent): the guest's program gets an error, no endless wait
//   G our own relay became ready after the pick: the session keeps FIRST (BOOT-4G: ours is for the next start), nothing breaks
// The SDK has two copies of this code: the engine in the page, and in a Worker (WORKER=1).
// usage: BROWSER=webkit|chromium [WORKER=1] [PORT=8176] node tests/relay-order.mjs   (about 50 s)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webkit, chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const WORKER = process.env.WORKER === '1', P0 = +(process.env.PORT || 8176), WHERE = WORKER ? 'engine in a Worker' : 'engine in the page';
const PORT = P0, FIRST = P0 + 1, SECOND = P0 + 2, root = process.cwd();
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const swap = (s, from, to) => { if (s.split(from).length !== 2) throw new Error('uk-relay.js: not found once: ' + from); return s.replace(from, () => to); };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  let b = fs.readFileSync(p);
  if (u.pathname === '/uk-relay.js') { // test only: the two public relays are the local ones
    let s = b.toString();
    s = swap(s, "ANURA_WISP = 'wss://anura.pro/'", `ANURA_WISP = 'ws://localhost:${FIRST}/'`);
    s = swap(s, "PUBLIC_WISP = 'wss://wisp.mercurywork.shop/v86/'", `PUBLIC_WISP = 'ws://localhost:${SECOND}/'`);
    b = Buffer.from(s);
  }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : b.length - +m[2], e = m[1] && m[2] ? Math.min(+m[2], b.length - 1) : b.length - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${e}/${b.length}`, 'content-length': e - a + 1 }); res.end(b.subarray(a, e + 1));
  } else { res.writeHead(200, { ...h, 'content-length': b.length }); res.end(b); }
}).listen(PORT);

// a Wisp relay that answers every HTTP request with its own name; mode: ok | refuse | hang | late (4 s) | cut (half an answer, then the relay is gone)
const pkt = (t, id, b) => { const x = Buffer.alloc(5 + b.length); x[0] = t; x.writeUInt32LE(id, 1); Buffer.from(b).copy(x, 5); return x; };
function relay(port, name, delay) {
  const r = { mode: 'ok', opened: 0, live: new Set() };
  new WebSocketServer({ port }).on('connection', (ws) => {
    r.opened++; r.live.add(ws); ws.on('close', () => r.live.delete(ws)); ws.on('error', () => {});
    if (r.mode === 'refuse') { ws.close(); return; }
    if (r.mode === 'hang') return;
    const credit = Buffer.alloc(4); credit.writeUInt32LE(1024);
    setTimeout(() => { if (ws.readyState === 1) ws.send(pkt(3, 0, credit)); }, r.mode === 'late' ? 4000 : delay);
    const st = new Map();
    ws.on('message', (d) => {
      const b = Buffer.from(d); if (b.length < 5) return;
      const id = b.readUInt32LE(1);
      if (b[0] === 1) st.set(id, '');
      else if (b[0] === 2 && st.has(id)) {
        const q = st.get(id) + b.subarray(5).toString('latin1'); st.set(id, q);
        if (!q.includes('\r\n\r\n')) return;
        if (r.mode === 'cut') { r.mode = 'refuse'; ws.send(pkt(2, id, Buffer.concat([Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 200000\r\nConnection: close\r\n\r\n'), Buffer.alloc(100000, 120)]))); setTimeout(() => ws.terminate(), 300); return; }
        ws.send(pkt(2, id, Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${name.length}\r\nConnection: close\r\n\r\n${name}`)));
        ws.send(pkt(4, id, [2])); st.delete(id);
      } else if (b[0] === 4) st.delete(id);
    });
  });
  return r;
}
const first = relay(FIRST, 'relay-first', 400), second = relay(SECOND, 'relay-second', 0);

const out = []; let bad = 0, ctx = null, own = 0;
const check = (c, m) => { const l = `${c ? 'OK  ' : 'FAIL'} ${m}`; out.push(l); console.log(l); if (!c) bad++; };
try {
  // no service worker: in WebKit its requests pass by the routes below, so the fake Turnstile was never used
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ro-')), { serviceWorkers: 'block', viewport: { width: 1200, height: 800 } });
  // Turnstile's script comes 3 s late, then our relay's token and probe work: ready, but after the pick
  await ctx.route((u) => /^https?:/.test(u.protocol) && u.hostname !== 'localhost', async (r) => {
    const u = r.request().url();
    if (/turnstile/.test(u)) { await new Promise((x) => setTimeout(x, 3000)); return r.fulfill({ contentType: 'text/javascript', body: "window.turnstile={render:(b,o)=>{setTimeout(()=>o.callback('x'),0);return 'id'},execute(){},remove(){},reset(){}}" }).catch(() => {}); }
    if (/\/token$/.test(u)) return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ token: 'x.y', exp: Math.floor(Date.now() / 1000) + 600 }) });
    return r.abort();
  });
  await ctx.routeWebSocket(/feitores-varanda-0a/, (ws) => { own++; ws.send(Buffer.from(pkt(3, 0, [128, 0, 0, 0]))); });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => console.log('[page error] ' + e.message));
  first.mode = 'refuse';
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0${WORKER ? '&ukworker=1' : ''}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 120000, polling: 300 });
  check(await p.evaluate(() => window.__uk.relayLate === true), 'the page started with the two public relays (its own was late)');
  const get = async () => { // one request from the guest: which relay carried it, and the seconds it took
    const t0 = Date.now();
    const o = await p.evaluate(() => window.__uk.vm.exec('/bin/busybox', ['sh', '-c', 'busybox wget -q -T 20 -O - http://who.test/ 2>&1; echo RC=$?'], { user: 'root', timeout: 30000 }).then((r) => r.stdout + r.stderr, (e) => 'exec: ' + e.message));
    return { rc: +(/RC=(\d+)/.exec(o) || [0, -1])[1], who: (/relay-(first|second)/.exec(o) || [o.trim().slice(0, 80) || 'nothing'])[0], s: (Date.now() - t0) / 1000 };
  };
  const step = async (id, what, mode, want, max) => {
    first.mode = mode;
    for (const r of [first, second]) for (const ws of r.live) ws.terminate();
    await p.waitForTimeout(700);
    const g = await get();
    check(g.who === want && g.s <= max, `${id} ${what}: ${g.who} in ${g.s.toFixed(1)} s (want ${want}, at most ${max} s) [${TAG}, ${WHERE}]`);
  };
  await step('0', 'the first relay is down from the start', 'refuse', 'relay-second', 3);
  await step('A', 'the first relay answers', 'ok', 'relay-first', 8);
  await step('B', 'after a closed session', 'ok', 'relay-first', 8);
  await step('C', 'the first relay refuses', 'refuse', 'relay-second', 3);
  await step('D', 'the first relay hangs', 'hang', 'relay-second', 8);
  await step('E', 'the first relay is back', 'ok', 'relay-first', 8);
  first.mode = 'cut';
  const cut = await get();
  check(cut.rc > 0 && cut.s <= 5, `F the first relay dies in the middle of a download: wget ended in ${cut.s.toFixed(1)} s with code ${cut.rc} (want an error, at most 5 s) [${TAG}, ${WHERE}]`);
  const after = await get();
  check(after.who === 'relay-second' && after.s <= 3, `F the next download: ${after.who} in ${after.s.toFixed(1)} s (want relay-second, at most 3 s) [${TAG}, ${WHERE}]`);
  await p.waitForFunction(() => window.__uk.relayToken, null, { timeout: 15000 });
  const tok = await p.evaluate(() => window.__uk.relayToken);
  await step('G', `our relay became ready after the pick (token: ${tok}, probes: ${own})`, 'ok', 'relay-first', 8);
  check(tok === 'ok' && own > 0, 'G our relay really was ready');
  await step('H', 'the first relay answers after 4 s', 'late', 'relay-second', 8);
  await p.waitForTimeout(2500);
  check(first.live.size === 0 && second.live.size === 1, `H the late session is closed: ${first.live.size} open at the first relay, ${second.live.size} at the second (want 0 and 1) [${TAG}, ${WHERE}]`);
  for (const [mode, max] of [['refuse', 3], ['hang', 12]]) { // the SDK gives up after 10 s; it tries again 5 s after a failure
    first.mode = second.mode = mode;
    for (const r of [first, second]) for (const ws of r.live) ws.terminate();
    await p.waitForTimeout(5500);
    const g = await get();
    check(g.rc > 0 && g.s <= max, `I no relay (${mode}): wget ended in ${g.s.toFixed(1)} s with code ${g.rc} (want an error, at most ${max} s) [${TAG}, ${WHERE}]`);
  }
} catch (e) { check(false, 'the test did not finish: ' + String(e && e.message || e).slice(0, 300)); }
const s = ['=== SUMMARY ===', ...out, `sessions opened: first ${first.opened}, second ${second.opened}`, bad ? `RESULT FAIL (${bad})` : 'RESULT OK'].join('\n');
console.log(s); fs.writeFileSync(`relay-order-${WORKER ? 'worker' : 'page'}.txt`, s + '\n');
if (ctx) await Promise.race([ctx.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
process.exit(bad ? 1 : 0);
