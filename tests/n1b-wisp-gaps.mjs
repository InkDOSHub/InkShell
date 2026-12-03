// Item N1b (measure only, follow-up of N1; N1 header follows)
// Item N1 (measure only): where the Wisp download path is slow, in stages, in the real page (?engine=unkernel, ?mem=384).
// A local Wisp relay (node, `ws`) serves N MB of HTTP instantly from memory, so the internet and the public relay drop out;
// the same file is read at each layer: (1) page JS WebSocket alone (relay -> JS, no guest), (2) the guest's wget -> /dev/null
// (adds the SDK Wisp/TCP code, the virtual NIC and the guest TCP/IP stack), (3) wget -> tmpfs, (4) wget -> the data disk
// (+ sync), (5) disk write alone (dd, no network). Then the same two layers through the PUBLIC relay (Range of a real Alpine ISO)
// for the relay/internet share. Instrumentation (test only, core.mjs served patched, never the site): ms spent on the page
// main thread in the WebSocket handler (Wisp parse + TCP stack + frame build), in wasm_driver_net_recv (copy into guest RAM)
// and wasm_driver_net_send (guest ACKs), plus frames, bytes. Heap growth = PSS of the web process (smaps) per MB.
// Numbers [CI-WebKit]. usage: BROWSER=webkit node tests/n1-wisp-stages.mjs
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { WebSocketServer } from 'ws';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const SIZE_MB = +(process.env.SIZE_MB || 32);
const PORT = 8128, RELAY = 8129;
// instrumentation, each text must occur exactly once in core.mjs
const P = [
  ['if (ws === s) return onPacket(m);',
   'if (ws === s) { const N = globalThis.__n1, t = performance.now(); if (!N.t0) N.t0 = t; N.tl = t; N.wsMsgs++; N.wsBytes += m.length; if (N.log && N.wsLog.length < 60000) N.wsLog.push([t, m.length]); onPacket(m); N.wsMs += performance.now() - t; return; }'],
  ['this.netRx.push(frame);', 'this.netRx.push(frame); { const N = globalThis.__n1; N.rxQ++; if (N.rxQ > N.rxQMax) N.rxQMax = N.rxQ; }'],
  ['const f = k.netRx.shift();', 'const N1 = globalThis.__n1, t1 = performance.now(); const f = k.netRx.shift(); if (f) N1.rxQ--; N1.shiftMs += performance.now() - t1;'],
  ['if (buf) k.u8().set(f.subarray(0, Number(max)), Number(buf));', 'if (buf) { const t2 = performance.now(); k.u8().set(f.subarray(0, Number(max)), Number(buf)); N1.copyMs += performance.now() - t2; N1.rxFrames++; N1.rxBytes += f.length; }'],
  ['k.opts.net?.send(k.u8().slice(p, p + Number(len)));', '{ const N = globalThis.__n1, t = performance.now(); const fr = k.u8().slice(p, p + Number(len)); k.opts.net?.send(fr); N.txMs += performance.now() - t; N.txFrames++; if (N.log && N.txLog.length < 60000 && fr.length >= 54 && fr[12] === 8 && fr[23] === 6) N.txLog.push([t, fr.length, (fr[42] << 24 | fr[43] << 16 | fr[44] << 8 | fr[45]) >>> 0, fr[48] << 8 | fr[49], fr[47]]); }'],
];
const N1INIT = 'globalThis.__n1 = globalThis.__n1 || { t0: 0, tl: 0, wsMsgs: 0, wsBytes: 0, wsMs: 0, rxQ: 0, rxQMax: 0, shiftMs: 0, copyMs: 0, rxFrames: 0, rxBytes: 0, txMs: 0, txFrames: 0, log: 0, wsLog: [], txLog: [] };\n';
let patched = 0;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (u.pathname === '/vendor/unkernel/_chunks/core.mjs') {
    let s = fs.readFileSync(p, 'utf8');
    for (const [a, b] of P) { if (s.split(a).length !== 2) throw new Error('patch text not found once: ' + a.slice(0, 40)); s = s.replace(a, () => b); }
    s = N1INIT + s; patched++;
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(s) }); res.end(s); return;
  }
  const size = fs.statSync(p).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
// local Wisp v1 relay: any CONNECT is answered, after the first DATA (the request), with an HTTP 200 of SIZE_MB, in 16 KB DATA packets
const wss = new WebSocketServer({ port: RELAY });
const wp = (t, id, body) => { const b = Buffer.alloc(5 + body.length); b[0] = t; b.writeUInt32LE(id, 1); Buffer.from(body).copy(b, 5); return b; };
const chunk = Buffer.alloc(16384, 0x61);
wss.on('connection', (ws) => {
  const c = Buffer.alloc(4); c.writeUInt32LE(1024); ws.send(wp(3, 0, c));
  const st = new Map();
  ws.on('message', (d) => {
    const b = Buffer.from(d); if (b.length < 5) return;
    const id = b.readUInt32LE(1);
    if (b[0] === 1) st.set(id, { sent: false });
    else if (b[0] === 2 && st.get(id) && !st.get(id).sent) {
      st.get(id).sent = true;
      const total = SIZE_MB << 20, head = Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${total}\r\nConnection: close\r\n\r\n`);
      let left = total; ws.send(wp(2, id, head));
      const pump = () => {
        while (left > 0 && ws.bufferedAmount < (4 << 20)) { const n = Math.min(left, chunk.length); ws.send(wp(2, id, chunk.subarray(0, n))); left -= n; }
        if (left > 0) setTimeout(pump, 1); else ws.send(wp(4, id, [2]));
      };
      pump();
    } else if (b[0] === 4) st.delete(id);
  });
});
const BASE = 'http://localhost:8128/index.html';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const MB = (b) => Math.round(b / 1048576);

// ---- browser processes: PSS / RSS by class ----
function classOf(args) {
  if (/^(bwrap|xdg-dbus-proxy|Xvfb|xvfb)/.test(args)) return null;
  if (WK) { if (/WebProcess/.test(args)) return 'web'; if (/NetworkProcess/.test(args)) return 'net'; if (/GPUProcess/.test(args)) return 'gpu'; return 'ui'; } // WPE/GTK WebKit: WPEWebProcess, WPENetworkProcess, ...
  const t = /--type=([\w-]+)/.exec(args);
  if (!t) return 'ui';
  if (t[1] === 'renderer') return 'web';
  if (t[1] === 'gpu-process') return 'gpu';
  if (t[1] === 'utility' && /network/i.test(args)) return 'net';
  return 'other';
}
function procs() {
  const o = { ui: 0, web: 0, net: 0, gpu: 0, other: 0, total: 0, rss: 0, n: 0 }, list = [];
  try {
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[3]) || /\bnode\b/.test(m[3])) continue;
      const c = classOf(m[3]);
      if (!c) continue;
      let kb = 0;
      try { kb = +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) { continue; }
      o[c] += kb / 1024; o.total += kb / 1024; o.rss += +m[2] / 1024; o.n++; list.push(c + ' ' + Math.round(kb / 1024) + ' ' + m[3].replace(/\s+--.*/, '').split('/').slice(-2).join('/').slice(0, 70));
    }
  } catch (e) {}
  for (const k of Object.keys(o)) o[k] = Math.round(o[k]);
  if (process.env.PSLIST) say('  processes: ' + list.join(' | '));
  o.maps = webMaps();
  return o;
}
// round 2: inside the biggest web content process, PSS by mapping kind (/proc/PID/smaps): the big anonymous reservations (a wasm
// Memory: the guest's RAM, a program's Memory), anonymous executable (compiled wasm/JS code), other anonymous (JS heap, malloc), files
function webMaps() {
  try {
    let best = 0, pid = 0;
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (m && !/\bnode\b/.test(m[3]) && /chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[3]) && classOf(m[3]) === 'web' && +m[2] > best) { best = +m[2]; pid = +m[1]; }
    }
    if (!pid) return null;
    const o = { big: [], code: 0, anon: 0, file: 0 };
    let cur = null;
    const flush = () => { if (!cur) return; const mb = cur.pss / 1024; if (cur.anon && cur.size >= 256 * 1048576) o.big.push(`${(cur.size / 1073741824).toFixed(1)}G:${Math.round(mb)}`); else if (cur.anon && /x/.test(cur.perm)) o.code += mb; else if (cur.anon) o.anon += mb; else o.file += mb; };
    for (const ln of fs.readFileSync('/proc/' + pid + '/smaps', 'utf8').split('\n')) {
      const h = /^([0-9a-f]+)-([0-9a-f]+)\s+(\S+)\s+\S+\s+\S+\s+(\d+)\s*(.*)$/.exec(ln);
      if (h) { flush(); cur = { size: Number(BigInt('0x' + h[2]) - BigInt('0x' + h[1])), perm: h[3], anon: h[4] === '0' && !/^\//.test(h[5]), pss: 0 }; continue; }
      const p = /^Pss:\s+(\d+)/.exec(ln); if (p && cur) cur.pss = +p[1];
    }
    flush();
    o.big = o.big.filter((x) => !/:0$/.test(x)); o.code = Math.round(o.code); o.anon = Math.round(o.anon); o.file = Math.round(o.file);
    return o;
  } catch (e) { return { err: String(e && e.message || e) }; }
}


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


// ---- stages ----
const N1 = (p) => p.evaluate(() => (window.__n1 ? JSON.parse(JSON.stringify({ ...window.__n1, wsLog: undefined, txLog: undefined })) : null)).catch(() => null);
const RAW = ([url, host, port, req, stopMB]) => new Promise((resolve) => { // page JS only: Wisp CONNECT + one HTTP GET, stops after stopMB
  const ws = new WebSocket(url); ws.binaryType = 'arraybuffer';
  let t0 = 0, tl = 0, bytes = 0, msgs = 0, up = false, done = false;
  const tm = setTimeout(() => { ws.close(); resolve({ err: 'timeout', bytes, msgs }); }, 240000);
  const fin = () => { if (done) return; done = true; clearTimeout(tm); try { ws.close(); } catch (e) {} resolve({ bytes, msgs, ms: tl - t0 }); };
  ws.onerror = () => { clearTimeout(tm); resolve({ err: 'ws error', bytes, msgs }); };
  ws.onmessage = (e) => {
    const m = new Uint8Array(e.data, 0, Math.min(5, e.data.byteLength)), t = performance.now();
    if (m[0] === 3 && !up) {
      up = true;
      const h = new TextEncoder().encode(host), c = new Uint8Array(5 + 3 + h.length); c[0] = 1; c[1] = 1; new DataView(c.buffer).setUint16(6, port, true); c.set(h, 8); ws.send(c);
      const r = new TextEncoder().encode(req), d = new Uint8Array(5 + r.length); d[0] = 2; d[1] = 1; d.set(r, 5); ws.send(d);
    } else if (m[0] === 2) { if (!t0) t0 = t; tl = t; bytes += e.data.byteLength - 5; msgs++; if (bytes >= stopMB * 1048576) fin(); }
    else if (m[0] === 4) fin();
  };
});
const PUBLIC_WISP = 'wss://wisp.mercurywork.shop/v86/';
let iso = null;
try {
  const idx = await (await fetch('http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/')).text();
  iso = (/href="(alpine-virt-[\d.]+-x86_64\.iso)"/.exec(idx) || [])[1] || null;
} catch (e) { say('public listing failed: ' + e.message); }
if (!iso) { say('=== SUMMARY ===\nFAIL: no public ISO listing'); process.exit(1); }
const HOST = 'dl-cdn.alpinelinux.org', PATHN = `/alpine/latest-stable/releases/x86_64/${iso}`, URL_ = `http://${HOST}${PATHN}`;
const REQ = `GET ${PATHN} HTTP/1.1\r\nHost: ${HOST}\r\nRange: bytes=0-33554431\r\nConnection: close\r\n\r\n`;
const pct = (a, q) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return +b[Math.min(b.length - 1, Math.floor(q * b.length))].toFixed(1); };
const R = { rows: [], notes: [] };
const row = (stage, mbs, extra) => { R.rows.push({ stage, mbs, ...extra }); say(`[${TAG}] ${stage}: ${mbs} MB/s ${JSON.stringify(extra)}`); };
let ver = '?';
const browser = await (WK ? webkit : chromium).launch(); ver = browser.version();
try {
  const t = await page(browser, BASE + '?engine=unkernel&mem=384&wisp=' + encodeURIComponent(PUBLIC_WISP));
  if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
  await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).catch(() => {});
  await t.p.waitForTimeout(6000);
  R.inPage = !!(await N1(t.p));
  const raw = async (label) => { const r = await t.p.evaluate(RAW, [PUBLIC_WISP, HOST, 80, REQ, 32]); row(label, r.ms ? +((r.bytes / 1048576) / (r.ms / 1000)).toFixed(2) : 0, { ms: Math.round(r.ms || 0), msgs: r.msgs, err: r.err }); return r; };
  await raw('R1 page JS WebSocket, public relay, Range 32 MB (control, before)');
  const who = await sh(t, 'id -un; echo HOME=$HOME; df -h $HOME /tmp 2>&1 | tail -2', 30000);
  say('guest user: ' + (who.out || '?').replace(/\n/g, ' | '));
  R.notes.push('guest: ' + (who.out || '?').replace(/\s+/g, ' ').slice(0, 120));
  // (b) guest wget, no pipe, Range 32 MB, to /dev/null, with arrival/ACK logs
  await t.p.evaluate(() => { const N = window.__n1; N.wsLog = []; N.txLog = []; N.log = 1; });
  const n0 = await N1(t.p), t0 = Date.now();
  const g = await sh(t, `timeout 30 wget -q -O /dev/null ${URL_}; echo wgetrc=$?`, 900000);
  const ms = Date.now() - t0, n1 = await N1(t.p);
  const log = await t.p.evaluate(() => { const N = window.__n1; N.log = 0; return { ws: N.wsLog, tx: N.txLog }; });
  const d = (k) => (n1 && n0 ? Math.round(n1[k] - n0[k]) : null);
  const mbIn = (d('wsBytes') || 0) / 1048576;
  row('G1 guest wget -O /dev/null (no pipe, no Range, 30 s cap), public relay', +(mbIn / (ms / 1000)).toFixed(2), { ms, mbIn: +mbIn.toFixed(1), rc: g.out && g.out.trim().slice(-10), wsMsgs: d('wsMsgs'), wsMs: d('wsMs'), copyMs: d('copyMs'), txMs: d('txMs'), frames: d('rxFrames') });
  // (a) gaps
  const ws = log.ws, tx = log.tx, gaps = [];
  for (let i = 1; i < ws.length; i++) gaps.push(ws[i][0] - ws[i - 1][0]);
  const big = gaps.filter((x) => x > 20), sumBig = big.reduce((a, b) => a + b, 0), sumAll = gaps.reduce((a, b) => a + b, 0);
  // for each big gap: was there a guest packet (ACK/window update) sent during/just before the end of the gap, and how soon before the next message?
  let ackBefore = [], zeroWin = 0, lastAckGap = [];
  let j = 0;
  for (let i = 1; i < ws.length; i++) {
    if (ws[i][0] - ws[i - 1][0] <= 20) continue;
    const a = ws[i - 1][0], b = ws[i][0];
    while (j < tx.length && tx[j][0] < a) j++;
    let k = j, n = 0, lastT = null;
    for (; k < tx.length && tx[k][0] <= b; k++) { n++; lastT = tx[k][0]; if (tx[k][3] === 0) zeroWin++; }
    ackBefore.push(n); if (lastT != null) lastAckGap.push(b - lastT);
  }
  const wins = tx.map((x) => x[3]).filter((x) => x != null);
  const st = { msgs: ws.length, gapMedianMs: pct(gaps, .5), gapP90Ms: pct(gaps, .9), gapMaxMs: pct(gaps, 1), bigGaps: big.length, bigGapMedianMs: pct(big, .5), bigGapShareOfTime: sumAll ? +(sumBig / sumAll).toFixed(2) : null,
    guestPkts: tx.length, winMin: wins.length ? Math.min(...wins) : null, winMedian: pct(wins, .5), zeroWinPkts: wins.filter((x) => x === 0).length,
    acksPerBigGapMedian: pct(ackBefore, .5), msgAfterLastAckMsMedian: pct(lastAckGap, .5) };
  R.gaps = st; say('GAPS ' + JSON.stringify(st));
  await raw('R2 page JS WebSocket, public relay again (control, after)');
  // (c) disk: wget local relay is gone here (public only); use the public relay file to $HOME and dd to $HOME, sync timed separately
  const w = await sh(t, `cd $HOME && timeout 20 wget -q -O n1b.bin ${URL_}; echo wgetrc=$?; ls -l n1b.bin 2>&1 | head -1`, 900000);
  const sz = +((/\s(\d{6,})\s/.exec(w.out || '') || [0, 0])[1]) / 1048576;
  row('D1 guest wget -> $HOME file (public relay, 20 s cap, no sync)', +(sz / (w.ms / 1000)).toFixed(2), { ms: w.ms, mb: +sz.toFixed(1), out: w.out && w.out.trim().replace(/\s+/g, ' ').slice(-60) });
  const sy = await sh(t, 'sync; echo synced', 600000);
  row('D2 sync after D1 (flush to disk)', +(sz / (sy.ms / 1000)).toFixed(2), { ms: sy.ms });
  await sh(t, 'cd $HOME && rm -f n1b.bin; sync', 120000);
  const dd = await sh(t, 'cd $HOME && dd if=/dev/zero of=n1bd.bin bs=1M count=32 2>&1 | tail -1; sync; echo done', 600000);
  row('D3 guest dd 32 MB -> $HOME + sync (disk alone, no network)', +(32 / (dd.ms / 1000)).toFixed(2), { ms: dd.ms, out: dd.out && dd.out.trim().replace(/\s+/g, ' ').slice(-70) });
  await sh(t, 'cd $HOME && rm -f n1bd.bin; sync', 120000);
  const tm = await sh(t, 'dd if=/dev/zero of=/tmp/n1bt.bin bs=1M count=32 2>&1 | tail -1; rm -f /tmp/n1bt.bin; echo done', 120000);
  row('D4 guest dd 32 MB -> /tmp (tmpfs, no sync)', +(32 / (tm.ms / 1000)).toFixed(2), { ms: tm.ms });
  await t.ctx.close();
} catch (e) { say('ERROR ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
await browser.close().catch(() => {});

const md = [`### N1b Wisp gaps [${TAG} ${ver}], public relay, 32 MB, 1 rep`, '', '| stage | MB/s | detail |', '|---|---|---|'];
for (const x of R.rows) md.push(`| ${x.stage} | **${x.mbs}** | ${JSON.stringify({ ...x, stage: undefined, mbs: undefined })} |`);
md.push('', 'gaps: ' + JSON.stringify(R.gaps), '', R.notes.join(' | '), `core.mjs served patched ${patched} time(s) (instrumentation only).`);
const g = R.gaps || {}, byS = (p) => R.rows.find((x) => x.stage.startsWith(p)) || {};
const sum = ['=== SUMMARY ===',
  `R1 page WS public ${byS('R1').mbs} MB/s (${byS('R1').err || 'ok'}), R2 after ${byS('R2').mbs} MB/s (${byS('R2').err || 'ok'}) [${TAG}]`,
  `G1 guest wget no pipe public ${byS('G1').mbs} MB/s, ${byS('G1').mbIn} MB in ${byS('G1').ms} ms, rc ${byS('G1').rc}, ws ${byS('G1').wsMs} copy ${byS('G1').copyMs} ack ${byS('G1').txMs} ms`,
  `ws msgs ${g.msgs}, gap median ${g.gapMedianMs} p90 ${g.gapP90Ms} max ${g.gapMaxMs} ms; gaps>20ms: ${g.bigGaps} (median ${g.bigGapMedianMs} ms, ${g.bigGapShareOfTime} of time)`,
  `guest pkts ${g.guestPkts}, rcv window min ${g.winMin} median ${g.winMedian}, zero-window ${g.zeroWinPkts}`,
  `per big gap: guest pkts median ${g.acksPerBigGapMedian}, next msg after last guest pkt median ${g.msgAfterLastAckMsMedian} ms`,
  `D1 wget->HOME ${byS('D1').mbs} MB/s, D2 sync ${byS('D2').ms} ms, D3 dd+sync ${byS('D3').mbs} MB/s, D4 dd /tmp ${byS('D4').mbs} MB/s`,
  `D1 out: ${byS('D1').out}`, `D3 out: ${byS('D3').out}`, R.notes[0] || '', R.err ? 'ERROR ' + R.err : ''].filter(Boolean);
const out = md.join('\n') + '\n\n' + sum.slice(0, 15).join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close(); wss.close();
process.exit(R.rows.length > 4 ? 0 : 1);
