// Item APK-RESUME (owner 8/12): the relay refuses CONNECTs past its per-minute limit (Wisp CLOSE 0x49, session stays open) and
// every TLS connect then reset until a page reload. The page (gcprobe.js) closes a session that threw 0x49 once idle so the SDK
// opens a new one. Test: a local Wisp relay with the same rule (LIMIT CONNECTs per session per 60 s window, refused ones count,
// CLOSE 0x49); the guest runs N quick fetches in a loop; all must succeed without a reload and without waiting 60 s,
// on more than one relay session. (Token expiry is covered by R4/net2, the wrapper's wait by the apk unit in page-unkernel.)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const LIMIT = +(process.env.LIMIT || 6), N = +(process.env.N || 20);
const PORT = 8170, RELAY = 8171;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = [];
const done = (lines) => { const s = ['=== SUMMARY ===', ...lines].join('\n'); say(s); fs.writeFileSync('apkresume-summary.txt', s + '\n'); };

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const hd = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  if (u.pathname === '/unkernel.js') { // test only: let the page use the local ws:// relay
    const a = "u.protocol !== 'wss:' || !u.hostname", s = fs.readFileSync(p, 'utf8');
    if (s.split(a).length !== 2) throw new Error('unkernel.js relay check not found');
    const o = s.replace(a, () => "(u.protocol !== 'wss:' && !(u.protocol === 'ws:' && u.hostname === 'localhost')) || !u.hostname");
    res.writeHead(200, { ...hd, 'content-length': Buffer.byteLength(o) }); res.end(o); return;
  }
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...hd, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...hd, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

const wss = new WebSocketServer({ port: RELAY });
const wp = (t, id, b) => { const x = Buffer.alloc(5 + b.length); x[0] = t; x.writeUInt32LE(id, 1); Buffer.from(b).copy(x, 5); return x; };
let SESSIONS = 0, REFUSED = 0, SERVED = 0;
wss.on('connection', (ws) => {
  SESSIONS++;
  const c = Buffer.alloc(4); c.writeUInt32LE(1024); ws.send(wp(3, 0, c));
  let opens = 0, win = Date.now(); const st = new Map();
  ws.on('message', (d) => {
    const b = Buffer.from(d); if (b.length < 5) return; const id = b.readUInt32LE(1);
    if (b[0] === 1) {
      if (Date.now() - win >= 60000) { win = Date.now(); opens = 0; }
      if (++opens > LIMIT) { REFUSED++; ws.send(wp(4, id, [0x49])); return; }
      if (b.subarray(8).toString() !== 'limit.test') { ws.send(wp(4, id, [0x42])); return; }
      st.set(id, '');
    } else if (b[0] === 2 && st.has(id)) {
      const r = st.get(id) + b.subarray(5).toString('latin1'); st.set(id, r); if (!r.includes('\r\n\r\n')) return;
      SERVED++; const body = 'hello-limit-ok';
      ws.send(wp(2, id, Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`))); ws.send(wp(4, id, [2])); st.delete(id);
    } else if (b[0] === 4) st.delete(id);
  });
});

let ctx = null, ok = false;
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ar-')), { viewport: { width: 1200, height: 800 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(500); } };
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&wisp=${encodeURIComponent('ws://localhost:' + RELAY + '/')}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000)) throw new Error('no prompt');
  await p.waitForTimeout(5000);
  const sh = async (cmd, id, ms) => { await p.evaluate(() => term.clear()); await p.waitForTimeout(800); await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`); const s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms); if (!s) throw new Error(id + ': no end'); return s; };
  const s0 = SESSIONS, t0 = Date.now();
  const sA = await sh(`g=0; i=0; while [ $i -lt ${N} ]; do i=$((i+1)); k=0; while [ $k -lt 4 ]; do k=$((k+1)); r=$(wget -q -T 20 -O - http://limit.test/s 2>/dev/null); [ "$r" = hello-limit-ok ] && { g=$((g+1)); break; }; sleep 3; done; done; echo GOOD=$g X`, 'a', 400000);
  const good = +((/GOOD=(\d+) X/.exec(sA)) || [0, -1])[1], secs = (Date.now() - t0) / 1000;
  const ok1 = good === N && SESSIONS - s0 >= 2 && secs < 55;
  out.push(`${ok1 ? 'OK  ' : 'FAIL'} A ${N} quick fetches over a relay that allows ${LIMIT} CONNECTs per session per minute: ${good} ok, relay sessions ${SESSIONS - s0}, refused ${REFUSED}, ${secs.toFixed(0)} s (limit window 60 s) [${TAG}]`);
  const info = await p.evaluate(() => JSON.stringify((window.__uk && window.__uk.gc) || {})).catch(() => '{}');
  out.push('     gc stats: ' + info.slice(0, 300));
  // B: after the limit, a fresh fetch works without a reload (the page is the same)
  const sB = await sh(`for k in 1 2 3 4; do r=$(wget -q -T 20 -O - http://limit.test/s 2>/dev/null); [ -n "$r" ] && break; sleep 3; done; echo B=$r X`, 'b', 120000);
  const okB = /B=hello-limit-ok X/.test(sB);
  out.push(`${okB ? 'OK  ' : 'FAIL'} B fetch after the limit, same page (no reload)`);
  // C (item APK-RESUME2): a multi-program WASM catalog install (--all-wasm) under the connect limit ends with every program installed;
  // a re-run skips them (already installed, same checksum). Catalog = 12 entries, all http://limit.test/s (body hello-limit-ok);
  // LIMIT per session is 6, so the pass hits 0x49 resets; the wrapper waits INKSOC_LIMIT_WAIT (5 s here) at 0 bytes, then a retry pass.
  const NP = 8;
  const sC = await sh(`rm -rf /tmp/arc; mkdir -p /tmp/arc; i=0; while [ $i -lt ${NP} ]; do i=$((i+1)); printf 'p%s\\thttp://limit.test/s\\tcd79d8664c4dbf24045384329fc39ed6d79cea6efcb1d25d67d11ff6ab67f186\\t14\\tMIT\\t/tmp/arc/p%s\\ttest\\n' $i $i; done > /tmp/arc/cat; INKSOC_PACE=0 INKSOC_APK=/bin/true INKSOC_CATS=/tmp/arc/cat INKSOC_WASM_DB=/tmp/arc/db INKSOC_LIMIT_WAIT=5 INKSOC_RETRY_WAIT=1 INKSOC_PROGRESS=1 timeout 240 apk add --all-wasm > /tmp/arc/log 2>&1; echo RC=$?; n=0; for f in /tmp/arc/p*; do [ -f $f ] && [ "$(cat $f)" = hello-limit-ok ] && n=$((n+1)); done; echo INST=$n X; grep -c 'waiting' /tmp/arc/log; tail -n 12 /tmp/arc/log | tr -d '\\r' | cut -c1-110`, 'c', 330000);
  const inst = +((/INST=(\d+) X/.exec(sC)) || [0, -1])[1];
  const sD = await sh(`INKSOC_APK=/bin/true INKSOC_CATS=/tmp/arc/cat INKSOC_WASM_DB=/tmp/arc/db apk add --all-wasm 2>&1 | grep -c 'already installed'; echo D X`, 'd', 120000);
  const skipped = +((/\n(\d+)\s*\n[^\n]*D X/.exec(sD)) || [0, -1])[1];
  const okC = inst === NP && skipped === NP;
  out.push(`${okC ? 'OK  ' : 'FAIL'} C --all-wasm of ${NP} programs under the limit: ${inst} installed, re-run skipped ${skipped} [${TAG}]`);
  if (!okC) out.push('     ' + sC.split('\n').slice(-16).join(' | ').slice(0, 1500));
  // E (item APK-PACE): with pacing (INKSOC_PACE=5 per 60 s, under the relay's 6) a fresh --all-wasm of 6 programs never reaches the
  // limit: 0 refused CONNECTs, all installed, apk printed one pause. First 65 s idle so the relay session starts a new window.
  await p.waitForTimeout(65000);
  const r0 = REFUSED, NE = 6, tE = Date.now();
  const sE = await sh(`rm -rf /tmp/are; mkdir -p /tmp/are; i=0; while [ $i -lt ${NE} ]; do i=$((i+1)); printf 'q%s\\thttp://limit.test/s\\tcd79d8664c4dbf24045384329fc39ed6d79cea6efcb1d25d67d11ff6ab67f186\\t14\\tMIT\\t/tmp/are/q%s\\ttest\\n' $i $i; done > /tmp/are/cat; INKSOC_PACE=5 INKSOC_APK=/bin/true INKSOC_CATS=/tmp/are/cat INKSOC_WASM_DB=/tmp/are/db INKSOC_LIMIT_WAIT=5 INKSOC_RETRY_WAIT=1 timeout 200 apk add --all-wasm > /tmp/are/log 2>&1; echo RC=$?; n=0; for f in /tmp/are/q*; do [ -f $f ] && [ "$(cat $f)" = hello-limit-ok ] && n=$((n+1)); done; echo INST=$n X; echo PAUSE=$(grep -c 'pausing' /tmp/are/log) X; tail -n 6 /tmp/are/log | tr -d '\\r' | cut -c1-110`, 'e', 260000);
  const instE = +((/INST=(\d+) X/.exec(sE)) || [0, -1])[1], pauses = +((/PAUSE=(\d+) X/.exec(sE)) || [0, -1])[1], refE = REFUSED - r0, secE = (Date.now() - tE) / 1000;
  const okE = instE === NE && refE === 0 && pauses >= 1;
  out.push(`${okE ? 'OK  ' : 'FAIL'} E paced --all-wasm of ${NE} programs (5 per minute, relay limit ${LIMIT}): ${instE} installed, refused ${refE}, pauses ${pauses}, ${secE.toFixed(0)} s [${TAG}]`);
  if (!okE) out.push('     ' + sE.split('\n').slice(-12).join(' | ').slice(0, 1200));
  ok = ok1 && okB && okC && okE;
} catch (e) { out.push('FAIL ' + (e && e.message || e)); }
if (ctx) await ctx.close().catch(() => {});
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'}`);
done(out);
process.exit(ok ? 0 : 1);
