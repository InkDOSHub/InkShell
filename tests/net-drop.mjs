// Item NET-DROP (owner's iPad 22/12: the guest's network stopped 5-8 min after the start and did not come back). Our relay runs on
// Cloudflare's free plan: one session opens 50 connections, then answers every new one with CLOSE 0x42 (measured on wisp-ci), and a
// program with a connection always open kept that session for ever. Here a local relay with the same rule stands in for ours, another
// for the public one. One boot; one guest connection stays open the whole time where the step allows it:
//   0 a host that never answers, given up by the guest after 6 s: the connection held open beside it lives on (40 s)
//   0b 40 connections to a host that refuses them: the page does not take that for the relay's limit (few new sessions)
//   1 130 connections one after the other, one more held open: all work, the held one lives
//   2 40 at once: all work
//   3 the session is cut and our relay refuses the token (401): the next connection works through the public relay
//   4 our relay takes tokens again: the next new session is ours, with a new token
//   5 our relay accepts the session and says nothing more: new connections work again within 30 s
//   6 what the page shows: the relay in use and the last problems (Network card), window.__uk.relayLog
// usage: BROWSER=webkit|chromium [WORKER=1] [PORT=8196] node tests/net-drop.mjs   (about 140 s)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webkit, chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const WORKER = process.env.WORKER === '1', PORT = +(process.env.PORT || 8196), WHERE = WORKER ? 'engine in a Worker' : 'engine in the page';
const OURS = PORT + 1, PUBLIC = PORT + 2, LIMIT = 50, root = process.cwd();
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const swap = (s, from, to) => { if (s.split(from).length !== 2) throw new Error('uk-relay.js: not found once: ' + from); return s.replace(from, () => to); };
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  let b = fs.readFileSync(p);
  if (u.pathname === '/uk-relay.js') { // test only: ours and the first public relay are local
    let s = b.toString();
    s = swap(s, "OWN_WISP = 'wss://wisp.feitores-varanda-0a.workers.dev/'", `OWN_WISP = 'ws://127.0.0.1:${OURS}/'`);
    s = swap(s, 'OWN_RELAY_HOST = /(^|\\.)feitores-varanda-0a\\.workers\\.dev$/', 'OWN_RELAY_HOST = /^127\\.0\\.0\\.1$/');
    s = swap(s, "ANURA_WISP = 'wss://anura.pro/'", `ANURA_WISP = 'ws://localhost:${PUBLIC}/'`);
    s = swap(s, 'NET_WAIT_MS = 1200', 'NET_WAIT_MS = 15000'); // our relay is the one this test is about
    b = Buffer.from(s);
  }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : b.length - +m[2], e = m[1] && m[2] ? Math.min(+m[2], b.length - 1) : b.length - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${e}/${b.length}`, 'content-length': e - a + 1 }); res.end(b.subarray(a, e + 1));
  } else { res.writeHead(200, { ...h, 'content-length': b.length }); res.end(b); }
}).listen(PORT);

const tokens = new Set(); let tokenN = 0, tokensOk = true;
const pkt = (t, id, b) => { const x = Buffer.alloc(5 + b.length); x[0] = t; x.writeUInt32LE(id, 1); Buffer.from(b).copy(x, 5); return x; };
// a Wisp relay that answers http://who.test/ with its name, holds http://hold.test/ open and, as relay/worker.js does, refuses localhost at
// once (0x48, not counted) and says nothing about a host that does not answer (dead.test); mode: ok | silent (after its hello)
function relay(port, name, limit, needToken) {
  const r = { mode: 'ok', opened: 0, refused401: 0, over: 0, most: 0, dead: 0, refusals: 0, probes: 0, holdOn: null, deadOn: null, live: new Set() };
  new WebSocketServer({ port, verifyClient: ({ req }, cb) => { const ok = !needToken || (tokensOk && tokens.has(new URL(req.url, 'http://x').searchParams.get('t'))); if (!ok) r.refused401++; cb(ok, 401); } }).on('connection', (ws) => {
    r.opened++; r.live.add(ws); r.most = Math.max(r.most, r.live.size); ws.on('close', () => r.live.delete(ws)); ws.on('error', () => {});
    const credit = Buffer.alloc(4); credit.writeUInt32LE(128); ws.send(pkt(3, 0, credit));
    const st = new Map(); let n = 0;
    ws.on('message', (d) => {
      const b = Buffer.from(d); if (b.length < 5 || r.mode === 'silent') return;
      const id = b.readUInt32LE(1);
      const host = b[0] === 1 ? b.subarray(8).toString('latin1') : '';
      if (host === 'localhost') { r.probes++; ws.send(pkt(4, id, [0x48])); return; }
      if (b[0] === 1) { if (++n > limit) { r.over++; ws.send(pkt(4, id, [0x42])); return; } if (host === 'refused.test') { r.refusals++; ws.send(pkt(4, id, [0x42])); return; } if (host === 'dead.test') { r.dead++; r.deadOn = ws; return; } st.set(id, ''); ws.send(pkt(3, id, credit)); }
      else if (b[0] === 2 && st.has(id)) {
        const q = st.get(id) + b.subarray(5).toString('latin1'); st.set(id, q);
        if (!q.includes('\r\n\r\n') || /hold\.test/.test(q)) { if (/hold\.test/.test(q)) r.holdOn = ws; return; }
        ws.send(pkt(2, id, Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${name.length}\r\nConnection: close\r\n\r\n${name}`)));
        ws.send(pkt(4, id, [2])); st.delete(id);
      } else if (b[0] === 4) st.delete(id);
    });
  });
  return r;
}
const ours = relay(OURS, 'relay-ours', LIMIT, true), pub = relay(PUBLIC, 'relay-public', 1e9, false);

const out = []; let bad = 0, ctx = null;
const check = (c, m) => { const l = `${c ? 'OK  ' : 'FAIL'} ${m} [${TAG}, ${WHERE}]`; out.push(l); console.log(l); if (!c) bad++; };
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'nd-')), { serviceWorkers: 'block', viewport: { width: 1200, height: 800 } });
  await ctx.route((u) => /^https?:/.test(u.protocol) && u.hostname !== 'localhost', async (r) => {
    const u = r.request().url();
    if (/turnstile/.test(u)) return r.fulfill({ contentType: 'text/javascript', body: "window.turnstile={render:(b,o)=>{setTimeout(()=>o.callback('x'),0);return 'id'},execute(){},remove(){},reset(){}}" });
    if (/\/token$/.test(u)) { const t = 't' + ++tokenN; tokens.add(t); return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ token: t, exp: Math.floor(Date.now() / 1000) + 600 }) }); }
    return r.abort();
  });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => console.log('[page error] ' + e.message));
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&uktick=2000${WORKER ? '&ukworker=1' : ''}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 120000, polling: 300 });
  const sh = (c, t = 60000) => p.evaluate(([c, t]) => window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: t }).then((r) => r.stdout + r.stderr, (e) => 'exec: ' + e.message), [c, t]);
  const GET = 'busybox wget -q -T 15 -O - http://who.test/ 2>&1';
  const tally = (o) => ({ ours: o.split('relay-ours').length - 1, pub: o.split('relay-public').length - 1 });
  const get = async (t = 15) => { const t0 = Date.now(), o = await sh(GET.replace('-T 15', '-T ' + t)); return { who: (/relay-(ours|public)/.exec(o) || [o.trim().slice(0, 80) || 'nothing'])[0], s: (Date.now() - t0) / 1000 }; };
  await sh('busybox wget -q -T 900 -O /dev/null http://hold.test/ >/dev/null 2>&1 & echo $! > /tmp/hold');
  const held = async () => /yes/.test(await sh('kill -0 $(cat /tmp/hold) 2>/dev/null && echo yes'));

  for (let i = 0; i < 50 && !ours.holdOn; i++) await p.waitForTimeout(200);
  const gaveUp = await sh('busybox wget -q -T 6 -O - http://dead.test/ 2>&1'), d0 = Date.now(); let cut = 0;
  while (!cut && Date.now() - d0 < 40000) { await p.waitForTimeout(2000); if (!(await held())) cut = (Date.now() - d0) / 1000; }
  check(!!ours.holdOn && ours.holdOn === ours.deadOn, `0 the case is set up: ${ours.dead} connection to a host that never answers, ${ours.holdOn === ours.deadOn ? 'in the same session as' : 'NOT in the session of'} the one held open (wget: ${gaveUp.trim().slice(0, 60)})`);
  check(!cut, `0 the connection held open ${cut ? 'was cut ' + cut.toFixed(0) + ' s' : 'is still there 40 s'} after the guest gave up the dead host (${ours.probes} probes)`);

  const before = ours.opened;
  await sh('i=0; while [ $i -lt 40 ]; do busybox wget -q -T 5 -O - http://refused.test/ 2>&1; i=$((i+1)); done', 90000);
  const extra = ours.opened - before;
  check(ours.refusals === 40 && extra <= 5, `0b a host that refuses: ${extra} new sessions for ${ours.refusals} refused connections (want at most 5 for 40)`);

  let t0 = Date.now(), n = tally(await sh(`i=0; while [ $i -lt 130 ]; do ${GET}; echo; i=$((i+1)); done`, 90000));
  check(n.ours === 130, `1 one after the other: ${n.ours} of 130 connections through our relay, ${n.pub} through the public one, in ${((Date.now() - t0) / 1000).toFixed(1)} s (${ours.opened} sessions, ${ours.over} refused)`);
  check(await held(), '1 the connection held open is still there');
  t0 = Date.now(); n = tally(await sh(`i=0; while [ $i -lt 40 ]; do ( ${GET}; echo ) & i=$((i+1)); done; wait`, 90000));
  check(n.ours === 40, `2 at once: ${n.ours} of 40 through our relay in ${((Date.now() - t0) / 1000).toFixed(1)} s (${ours.opened} sessions, ${ours.over} refused)`);
  check(await held(), '2 the connection held open is still there');
  await p.waitForTimeout(1500);
  check(ours.live.size <= 2 && ours.most <= 6, `2 old sessions are closed: ${ours.live.size} open at our relay (want at most 2), at most ${ours.most} at the same time (want at most 6)`);

  tokensOk = false; tokens.clear(); for (const ws of ours.live) ws.terminate();
  await p.waitForTimeout(700);
  let g = await get();
  check(g.who === 'relay-public' && g.s <= 8, `3 cut, then 401: ${g.who} in ${g.s.toFixed(1)} s (want relay-public, at most 8 s; ${ours.refused401} refused with 401)`);
  check(!(await held()), '3 the connection held open ended at once, it does not hang');

  tokensOk = true; await p.waitForTimeout(1000);
  const nt = tokenN; for (const ws of pub.live) ws.terminate();
  let tries = 0; do { await p.waitForTimeout(700); if (tries++) for (const ws of pub.live) ws.terminate(); g = await get(); } while (g.who !== 'relay-ours' && tries < 12);
  check(g.who === 'relay-ours', `4 tokens work again: ${g.who} after ${tries} new session(s), ${tokenN} tokens asked (${nt} before)`);

  ours.mode = 'silent'; t0 = Date.now(); tries = 0;
  do { tries++; g = await get(3); } while (!/^relay-/.test(g.who) && Date.now() - t0 < 60000);
  const back = (Date.now() - t0) / 1000;
  check(/^relay-/.test(g.who) && back <= 30, `5 our relay says nothing more: works again after ${back.toFixed(1)} s through ${g.who} (want at most 30 s; ${tries} tries of 3 s)`);

  const v = await p.evaluate(() => ({ relay: window.__uk.relay, log: window.__uk.relayLog || [], card: (document.getElementById('net-log') || {}).textContent || '', label: document.getElementById('net-label').textContent, term: (() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; })() }));
  check(/Relay now: localhost/.test(v.card) && /Last problems: .*\d\d:\d\d:\d\d/.test(v.card), '6 the Network card: ' + (v.card || 'nothing'));
  check(/public|custom/.test(v.label) && v.log.length > 0, `6 the label: ${v.label}; ${v.log.length} changes kept`);
  check(/network: now through localhost/.test(v.term), '6 one line in the terminal when the relay changed');
} catch (e) { check(false, 'the test did not finish: ' + String(e && e.message || e).slice(0, 300)); }
const s = ['=== SUMMARY ===', ...out, `our relay: ${ours.opened} sessions, ${ours.over} connections past its limit; public: ${pub.opened} sessions`, bad ? `RESULT FAIL (${bad})` : 'RESULT OK'].join('\n');
console.log(s); fs.writeFileSync(`net-drop-${WORKER ? 'worker' : 'page'}.txt`, s + '\n');
if (ctx) await Promise.race([ctx.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
process.exit(bad ? 1 : 0);
