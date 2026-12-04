// item NET-GC (measure only): which step of the SDK's network path in the kernel Worker makes the ~4 MB of JS garbage per MB
// received (BYOB1: a bare WebSocket makes ~0.02 MB/MB). Suspects (vendor/unkernel/web.mjs, the inline kernel Worker source):
//  Q = the TCP send queue (class ByteQueue) keeps every Wisp message (a view on the WebSocket's ArrayBuffer) until the guest ACKs it,
//      so the messages live long enough to leave the young generation and wait for a full collection;
//  F = NetStack.ipFrame makes a new Uint8Array per frame to the guest (~1.5 KB each), dropped after the copy into guest RAM.
// Variants (test only: this server serves a patched web.mjs, never the site): base; q = ring buffer queue (each message copied
// into one reused buffer, then dropped at once); f = frame pool (2 KB buffers given back after wasm_driver_net_recv); qf = both.
// Each variant: fresh browser, ?ukgc=off (no GC bursts, the raw garbage), local Wisp relay (node) serving SIZE_MB of HTTP,
// guest wget -> /dev/null 2x; web process anonymous PSS sampled every 250 ms: growth (peak - before) per MB.
// usage: BROWSER=webkit node tests/netgc.mjs
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { WebSocketServer } from 'ws';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const SIZE_MB = +(process.env.SIZE_MB || 64);
const PORT = 8150, RELAY = 8151;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// patches of the minified Worker source inside web.mjs (a string literal: no double quotes, backslashes or newlines here)
const Q = [['var st=class{chunks=[];head=0;length=0;push(e){e.length&&(this.chunks.push(e),this.length+=e.length)}drop(e){for(this.length-=e;e>0;){let t=this.chunks[0].length-this.head;if(e<t){this.head+=e;return}e-=t,this.chunks.shift(),this.head=0}}copyTo(e,t,n,r){let i=0,a=this.head+n;for(;a>=this.chunks[i].length;)a-=this.chunks[i++].length;for(;r>0;){let n=this.chunks[i++],o=Math.min(r,n.length-a);e.set(n.subarray(a,a+o),t),t+=o,r-=o,a=0}}};',
  'var st=class{b=new Uint8Array(1<<20);h=0;length=0;push(e){if(!e.length)return;let n=this.length+e.length;if(n>this.b.length){let c=this.b.length;for(;c<n;)c*=2;let x=new Uint8Array(c);this.copyTo(x,0,0,this.length);this.b=x;this.h=0}let L=this.b.length,w=(this.h+this.length)%L,k=Math.min(e.length,L-w);this.b.set(e.subarray(0,k),w);k<e.length&&this.b.set(e.subarray(k),0);this.length=n}drop(e){this.length-=e;this.h=this.length?(this.h+e)%this.b.length:0}copyTo(e,t,n,r){let L=this.b.length,s=(this.h+n)%L,k=Math.min(r,L-s);e.set(this.b.subarray(s,s+k),t);k<r&&e.set(this.b.subarray(0,r-k),t+k)}};']];
const F = [['let a=new Uint8Array(34+r);a.set(i,0)', 'let a=34+r<=2048?(self.__fp&&self.__fp.length?new Uint8Array(self.__fp.pop(),0,34+r):new Uint8Array(new ArrayBuffer(2048),0,34+r)):new Uint8Array(34+r);a.fill(0);a.set(i,0)'],
  ['wasm_driver_net_recv(t,n){let r=e.netRx.shift();return r?(t&&e.u8().set(r.subarray(0,Number(n)),Number(t)),BigInt(r.length)):0n}',
   'wasm_driver_net_recv(t,n){let r=e.netRx.shift();if(!r)return 0n;t&&e.u8().set(r.subarray(0,Number(n)),Number(t));let L=r.length;r.buffer.byteLength===2048&&r.byteOffset===0&&((self.__fp=self.__fp||[]).length<4096)&&self.__fp.push(r.buffer);return BigInt(L)}']];
let VARIANT = 'base';
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  if (u.pathname === '/unkernel.js') { // test only: the page accepts wss:// relays; let it use the local ws:// relay
    const a = "u.protocol !== 'wss:' || !u.hostname", s = fs.readFileSync(p, 'utf8');
    if (s.split(a).length !== 2) throw new Error('unkernel.js relay check not found');
    const out = s.replace(a, () => "(u.protocol !== 'wss:' && !(u.protocol === 'ws:' && u.hostname === 'localhost')) || !u.hostname");
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(out) }); res.end(out); return;
  }
  if (u.pathname === '/vendor/unkernel/web.mjs' && VARIANT !== 'base') {
    let s = fs.readFileSync(p, 'utf8');
    for (const [a, b] of [...(/q/.test(VARIANT) ? Q : []), ...(/f/.test(VARIANT) ? F : [])]) { if (s.split(a).length !== 2) throw new Error('patch text not found once: ' + a.slice(0, 40)); s = s.replace(a, () => b); }
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(s) }); res.end(s); return;
  }
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); // the SDK reads the Alpine image by Range
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
// local Wisp v1 relay: any CONNECT gets, after its first DATA (the request), an HTTP 200 of SIZE_MB in 16 KB DATA packets
const wss = new WebSocketServer({ port: RELAY });
const wp = (t, id, body) => { const b = Buffer.alloc(5 + body.length); b[0] = t; b.writeUInt32LE(id, 1); Buffer.from(body).copy(b, 5); return b; };
const chunk = Buffer.alloc(16384, 0x61);
wss.on('connection', (ws) => {
  const c = Buffer.alloc(4); c.writeUInt32LE(1024); ws.send(wp(3, 0, c));
  const st = new Map();
  ws.on('message', (d) => {
    const b = Buffer.from(d); if (b.length < 5) return;
    const id = b.readUInt32LE(1);
    if (b[0] === 1) { // CONNECT: only netgc.test is served; any other host (boot set-up's apk, DNS) is refused at once (0x42 unreachable)
      const host = b.subarray(8).toString();
      if (host !== 'netgc.test') { ws.send(wp(4, id, [0x42])); return; }
      st.set(id, { sent: false });
    }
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

function web() { // the biggest web content process: total PSS and anonymous (not the big wasm reservations, not code)
  try {
    let best = 0, pid = 0;
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[3])) continue;
      const isWeb = WK ? /WebProcess/.test(m[3]) : /--type=renderer/.test(m[3]);
      if (isWeb && +m[2] > best) { best = +m[2]; pid = +m[1]; }
    }
    if (!pid) return null;
    const o = { pss: 0, anon: 0 }; let cur = null;
    const flush = () => { if (!cur) return; o.pss += cur.pss; if (cur.anon && cur.size < 256 * 1048576 && !/x/.test(cur.perm)) o.anon += cur.pss; };
    for (const ln of fs.readFileSync('/proc/' + pid + '/smaps', 'utf8').split('\n')) {
      const h = /^([0-9a-f]+)-([0-9a-f]+)\s+(\S+)\s+\S+\s+\S+\s+(\d+)\s*(.*)$/.exec(ln);
      if (h) { flush(); cur = { size: Number(BigInt('0x' + h[2]) - BigInt('0x' + h[1])), perm: h[3], anon: h[4] === '0' && !/^\//.test(h[5]), pss: 0 }; continue; }
      const p = /^Pss:\s+(\d+)/.exec(ln); if (p && cur) cur.pss = +p[1];
    }
    flush();
    return { pss: Math.round(o.pss / 1024), anon: Math.round(o.anon / 1024) };
  } catch (e) { return null; }
}

const rows = [];
let seq = 0, lastScreen = '';
for (const v of (process.env.VARIANTS || 'base,q,f,qf').split(',')) {
  VARIANT = v;
  const browser = await (WK ? webkit : chromium).launch();
  const row = { v, runs: [] };
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => say('[page error] ' + e.message));
    const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
    const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { lastScreen = s.slice(-300).replace(/\s+/g, ' '); say('---- terminal ----\n' + s.slice(-1200)); return null; } await p.waitForTimeout(250); } };
    await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&mem=384&ukgc=off&wisp=${encodeURIComponent('ws://localhost:' + RELAY + '/')}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
    await p.waitForTimeout(6000);
    for (let r = 0; r < 2; r++) {
      const id = 'g' + (++seq);
      await p.evaluate(() => term.clear());
      await p.waitForTimeout(1500);
      const a = web(); let peak = a; const t0 = Date.now();
      const iv = setInterval(() => { const s = web(); if (s && peak && s.anon > peak.anon) peak = s; }, 250);
      await p.evaluate((t) => send(t), `echo ${id}-a; wget -q -O /dev/null http://netgc.test/big; echo ${id}-rc=$?\r`);
      const s = await until(new RegExp(id + '-rc=\\d+\\s*\\n'), 300000);
      clearInterval(iv);
      const ms = Date.now() - t0, rc = s ? +(new RegExp(id + '-rc=(\\d+)').exec(s) || [0, -1])[1] : -1;
      const x = { rc, s: +(ms / 1000).toFixed(1), mbs: +(SIZE_MB / (ms / 1000)).toFixed(1), anon0: a && a.anon, anonPeak: peak && peak.anon, dAnon: a && peak ? peak.anon - a.anon : null, perMB: a && peak ? +((peak.anon - a.anon) / SIZE_MB).toFixed(2) : null, pssPeak: peak && peak.pss };
      row.runs.push(x); say(`[${TAG}] ${v} run ${r + 1}: ${JSON.stringify(x)}`);
    }
    row.pool = await p.evaluate(() => null).catch(() => null);
    await ctx.close();
  } catch (e) { row.err = String(e && e.message || e) + (lastScreen ? ' | screen: ' + lastScreen.slice(-160) : ''); say('ERROR ' + v + ' ' + row.err); }
  await browser.close().catch(() => {});
  rows.push(row);
}

const NAMES = { base: 'base (SDK as is)', q: 'q  ring-buffer TCP queue', f: 'f  frame pool', qf: 'qf both' };
const avg = (r) => { const xs = r.runs.filter((x) => x.rc === 0 && x.perMB != null).map((x) => x.perMB); return xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : null; };
const base = rows.find((r) => r.v === 'base');
const sum = ['=== SUMMARY ===', `[${TAG}] NET-GC: guest wget ${SIZE_MB} MB via a local Wisp relay, ?ukgc=off, 2 runs per variant; anon = web process anonymous PSS growth (peak - before) per MB`,
  ...rows.map((r) => `${r.err || r.runs.some((x) => x.rc !== 0) ? 'FAIL' : 'OK  '} ${NAMES[r.v] || r.v}: ${avg(r)} MB/MB (${r.runs.map((x) => `+${x.dAnon} MB, ${x.s} s, ${x.mbs} MB/s, peak PSS ${x.pssPeak}`).join(' | ')})${r.err ? ' ERR ' + r.err : ''}`),
  `RESULT garbage per MB: ${rows.map((r) => r.v + ' ' + avg(r)).join(', ')} (gain wanted: a variant <= base / 2)`,
].join('\n');
say(sum);
fs.writeFileSync('netgc-summary.txt', sum + '\n');
wss.close(); srv.close();
process.exit(0);
