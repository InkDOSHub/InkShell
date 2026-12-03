// Item N2 gain proof (N1b measurement before/after the relay probe). Original N1 header follows.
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
  if (req.url === '/blank') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><body>n2</body></html>'); return; }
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
const OLD = 'wss://wisp.mercurywork.shop/v86/', NEW = 'wss://anura.pro/';
let iso = null;
try { const idx = await (await fetch('http://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/')).text(); iso = (/href="(alpine-virt-[\d.]+-x86_64\.iso)"/.exec(idx) || [])[1]; } catch (e) { say('listing failed ' + e.message); }
if (!iso) { say('=== SUMMARY ===\nFAIL: no ISO listing'); process.exit(1); }
const HOST = 'dl-cdn.alpinelinux.org', PATHN = `/alpine/latest-stable/releases/x86_64/${iso}`, URL_ = `http://${HOST}${PATHN}`;
const RUN = ([relay, nws, perWs, totalMB, timeoutMs]) => new Promise((resolve) => {
  const per = (totalMB << 20) / (nws * perWs), res = { streams: [], err: null }, t00 = performance.now();
  let live = nws * perWs, opened = 0;
  const gaps = [], enc = new TextEncoder();
  const done = () => { if (--live > 0) return; res.ms = performance.now() - t00; res.bytes = res.streams.reduce((a, s) => a + s.bytes, 0); res.gaps = gaps; resolve(res); };
  const tm = setTimeout(() => { res.err = 'timeout'; res.ms = performance.now() - t00; res.bytes = res.streams.reduce((a, s) => a + s.bytes, 0); res.gaps = gaps; resolve(res); }, timeoutMs);
  for (let w = 0; w < nws; w++) {
    const ws = new WebSocket(relay); ws.binaryType = 'arraybuffer';
    const S = []; for (let k = 0; k < perWs; k++) { const s = { bytes: 0, msgs: 0, close: null, first: 0, last: 0, fin: false }; S.push(s); res.streams.push(s); }
    let up = false;
    const fin = (s) => { if (s.fin) return; s.fin = true; done(); };
    ws.onerror = () => { if (!res.err) res.err = 'ws error ' + relay; for (const s of S) fin(s); };
    ws.onclose = () => { for (const s of S) fin(s); };
    ws.onmessage = (e) => {
      const t = performance.now(), v = new Uint8Array(e.data, 0, Math.min(9, e.data.byteLength));
      if (v[0] === 3 && !up) {
        up = true; if (++opened === nws) res.tOpen = t - t00;
        S.forEach((s, k) => {
          const id = k + 1, idx = w * perWs + k, from = Math.round(idx * per), to = Math.round((idx + 1) * per) - 1;
          const h = enc.encode(HOST), c = new Uint8Array(8 + h.length); c[0] = 1; new DataView(c.buffer).setUint32(1, id, true); c[5] = 1; new DataView(c.buffer).setUint16(6, 80, true);
          const cc = new Uint8Array(5 + 3 + h.length); cc[0] = 1; new DataView(cc.buffer).setUint32(1, id, true); cc[5] = 1; new DataView(cc.buffer).setUint16(6, 80, true); cc.set(h, 8); ws.send(cc);
          const r = enc.encode(`GET ${PATHN} HTTP/1.1\r\nHost: ${HOST}\r\nRange: bytes=${from}-${to}\r\nConnection: close\r\n\r\n`), d = new Uint8Array(5 + r.length); d[0] = 2; new DataView(d.buffer).setUint32(1, id, true); d.set(r, 5); ws.send(d);
          s.want = to - from + 1;
        });
      } else if (v[0] === 2 || v[0] === 4) {
        const s = S[new DataView(e.data).getUint32(1, true) - 1]; if (!s) return;
        if (v[0] === 2) { if (s.last) gaps.push(t - s.last); if (!s.first) s.first = t; s.last = t; s.bytes += e.data.byteLength - 5; s.msgs++; if (s.bytes >= s.want) fin(s); }
        else { s.close = e.data.byteLength > 5 ? v[5] : -1; fin(s); }
      }
    };
  }
});

const rows = [];
const row = (stage, mbs, extra) => { rows.push({ stage, mbs, ...extra }); say(`[${TAG}] ${stage}: ${mbs} MB/s ${JSON.stringify(extra)}`); };
let ver = '?';
// 0. control: page JS (localhost origin, no kernel), 8 MB Range, 1 stream / 4 streams on 1 WebSocket / 4 WebSockets, per relay
{
  const b = await (WK ? webkit : chromium).launch(); ver = b.version();
  const p = await (await b.newContext()).newPage(); await p.goto('http://localhost:8128/blank');
  for (const relay of [OLD, NEW]) for (const [label, nws, per] of [['1 stream', 1, 1], ['4 streams/1 ws', 1, 4], ['4 WebSockets', 4, 1]]) {
    const r = await p.evaluate(RUN, [relay, nws, per, 8, 60000]).catch((e) => ({ err: String(e), bytes: 0, ms: 1, streams: [] }));
    row(`C ${relay.replace('wss://', '').slice(0, 14)} ${label}`, r.bytes ? +((r.bytes / 1048576) / (r.ms / 1000)).toFixed(2) : 0, { mb: +(r.bytes / 1048576).toFixed(1), ms: Math.round(r.ms), err: r.err });
  }
  await b.close();
}
async function guest(label, q) {
  const browser = await (WK ? webkit : chromium).launch();
  try {
    const t = await page(browser, BASE + '?engine=unkernel&mem=384' + q);
    const tb = Date.now();
    if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
    const bootMs = Date.now() - tb + 0;
    await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).catch(() => {});
    await t.p.waitForTimeout(5000);
    const relay = await t.p.evaluate(() => (window.__uk && window.__uk.relay) || null);
    const txt = await t.text(); const rl = (/Wisp relay [^\n]*/.exec(txt) || [''])[0];
    const n0 = await N1(t.p), t0 = Date.now();
    const g = await sh(t, `timeout 30 wget -q -O /dev/null ${URL_}; echo wgetrc=$?`, 900000);
    const ms = Date.now() - t0, n1 = await N1(t.p), mb = n1 && n0 ? (n1.wsBytes - n0.wsBytes) / 1048576 : 0;
    row(`G ${label} guest wget -O /dev/null (30 s cap)`, +(mb / (ms / 1000)).toFixed(2), { mb: +mb.toFixed(1), ms, rc: g.out && g.out.trim().slice(-10), relay: relay && relay.url, probe: relay && relay.rates, line: rl.slice(0, 90), promptMs: (await t.p.evaluate(() => (window.__uk.stages.slice(-1)[0] || [0, 0])[1])) });
    await t.ctx.close();
  } catch (e) { say('ERROR ' + label + ' ' + (e && e.stack || e)); row(`G ${label} guest`, 0, { err: String(e && e.message || e) }); }
  await browser.close().catch(() => {});
}
await guest('BEFORE (?wisp=old relay, no probe)', '&wisp=' + encodeURIComponent(OLD));
await guest('AFTER (default: probe)', '');

const by = (p) => rows.find((x) => x.stage.startsWith(p)) || {};
const sum = ['=== SUMMARY ===', ...rows.filter((x) => x.stage.startsWith('C ')).map((x) => `${x.stage}: ${x.mbs} MB/s${x.err ? ' ' + x.err : ''} [${TAG}]`),
  ...rows.filter((x) => x.stage.startsWith('G ')).map((x) => `${x.stage}: ${x.mbs} MB/s (${x.mb} MB in ${x.ms} ms) relay ${x.relay || '-'} probe ${JSON.stringify(x.probe || null)} ${x.err || ''} [${TAG}]`)].slice(0, 15);
const out = sum.join('\n'); say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close(); wss.close();
process.exit(rows.some((x) => x.stage.startsWith('G ') && x.mbs > 0) ? 0 : 1);
