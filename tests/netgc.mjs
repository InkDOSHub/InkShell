// item NET-GC (measure only): which step of the SDK's network path in the kernel Worker makes the ~4 MB of JS garbage per MB
// received (BYOB1: a bare WebSocket makes ~0.02 MB/MB). Suspects (vendor/unkernel/web.mjs, the inline kernel Worker source):
//  Q = the TCP send queue (class ByteQueue) keeps every Wisp message (a view on the WebSocket's ArrayBuffer) until the guest ACKs it,
//      so the messages live long enough to leave the young generation and wait for a full collection;
//  F = NetStack.ipFrame makes a new Uint8Array per frame to the guest (~1.5 KB each), dropped after the copy into guest RAM.
// Variants (test only: this server serves a patched web.mjs, never the site): base; q = ring buffer queue (each message copied
// into one reused buffer, then dropped at once); f = frame pool (2 KB buffers given back after wasm_driver_net_recv); qf = both.
// Each variant: fresh browser, ?ukgc=off (no GC bursts, the raw garbage), local Wisp relay (node) serving SIZE_MB of HTTP,
// guest wget -> /dev/null 2x; web process anonymous PSS sampled every 250 ms: growth (peak - before) per MB.
// item NET-GC2 (measure, owner 4/12: "measure another part of the engine"): variant a = census. The page and the kernel Workers
// get __alcCensus (below) injected: every typed array / ArrayBuffer / DataView / slice / subarray / Promise / postMessage is
// counted by kind, 1 in 16 call sites sampled with its stack; sites are mapped back to the SDK source text. Tells which code
// allocates per MB received (q/f above did not cut the garbage: the TCP queue and the IP frames are not the source).
// item WK-GC (measure, owner 4/12: "find what makes WebKit make the garbage"): one trigger at a time, kernel in the Worker,
// web process anon growth per run (64 MB moved each): base = guest wget over Wisp (all of it); w = a bare WebSocket opened inside
// the kernel Worker receiving 64 MB in 16 KB messages, dropped (browser + socket only, no kernel); k = 64 MB through a pipe inside
// the guest (dd | cat: kernel CPU only, no JS I/O, no idle); i = 2000 short sleeps in the guest (idle/wake: JSPI suspend + timers).
// item WARM1 (measure): WK-GC round 2 showed the 2nd wget in a tab grows +0 MB: the growth is a one-time high-water mark. Variants
// warm (?ukgc=off) and warmg (default GC bursts): in one tab wget 4 MB, then 64 MB, then 64 MB; anon level vs before the first
// step after each, and after 30 s idle. If 4 MB already reaches most of it, the mark is a warm-up, not the size of the transfer.
// WARM1 round 2: round 1 gave 4 MB +15 MB, then 64 MB +200 (the 4 MB went at 14 MB/s, the 64 at 120 MB/s): is the mark set by the
// rate? r3 / r20 / rmax = one 64 MB wget at 3 MB/s (iPad-like) / 20 MB/s / unpaced, each the first transfer of a fresh profile.
// usage: BROWSER=webkit node tests/netgc.mjs   (VARIANTS=a,base for NET-GC2; VARIANTS=base,w,k,i for WK-GC; warm,warmg for WARM1)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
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
// WK-GC round 2: count the kernel's idle waits (each = a JSPI suspend + Promise + timers; variant i: ~11 KB of garbage each), and
// C = coalesce the wake-ups from the network: wake() waits 1 ms so the WebSocket messages of that ms share one wake
const IDL = [['t.stats.idles++;', 't.stats.idles++,self.__idl=(self.__idl||0)+1;']];
const C = [['wake(){let e=this.idleWake;this.idleWake=null,e&&e()}', 'wake(){if(this.__wq)return;this.__wq=1;setTimeout(()=>{this.__wq=0;let e=this.idleWake;this.idleWake=null,e&&e()},1)}']];
const IDLREP = `(function(){var s=-1;setInterval(function(){var n=self.__idl||0;if(n!==s){s=n;fetch('http://localhost:8150/__idl?n='+n).catch(function(){});}},300);})();`;
let IDLE = 0;
const F = [['let a=new Uint8Array(34+r);a.set(i,0)', 'let a=34+r<=2048?(self.__fp&&self.__fp.length?new Uint8Array(self.__fp.pop(),0,34+r):new Uint8Array(new ArrayBuffer(2048),0,34+r)):new Uint8Array(34+r);a.fill(0);a.set(i,0)'],
  ['wasm_driver_net_recv(t,n){let r=e.netRx.shift();return r?(t&&e.u8().set(r.subarray(0,Number(n)),Number(t)),BigInt(r.length)):0n}',
   'wasm_driver_net_recv(t,n){let r=e.netRx.shift();if(!r)return 0n;t&&e.u8().set(r.subarray(0,Number(n)),Number(t));let L=r.length;r.buffer.byteLength===2048&&r.byteOffset===0&&((self.__fp=self.__fp||[]).length<4096)&&self.__fp.push(r.buffer);return BigInt(L)}']];
let VARIANT = 'base';
// item NET-GC2 census (test only, injected by tests/netgc.mjs variant a): counts every JS buffer allocation in this realm
// (typed arrays, DataView, ArrayBuffer, slice/subarray, postMessage) by kind, and samples 1 in 16 call sites (stack), weighted.
// Reports to the test server every 2 s (absolute URL: workers run from blob: URLs).
// census function, serialized into the page and the kernel Workers
function __alcCensus(TAG, URLR) {
  if (self.__alcOn) return; self.__alcOn = 1;
  const K = {}, S = {}; let n = 0, dirty = 0;
  const NL = String.fromCharCode(10);
  function __alcSite() {
    const fr = String(new Error().stack || '').split(NL).map((l) => l.trim()).filter((l) => l && l.indexOf('__alc') < 0 && l.indexOf('[native code]') < 0 && !/^(at Object\.)?construct\b|^Error\b/.test(l));
    return fr.slice(0, 3).join(' < ');
  }
  function __alcNote(kind, bytes) {
    const k = K[kind] || (K[kind] = [0, 0]); k[0]++; k[1] += bytes; dirty = 1;
    if ((++n & 15) === 0) { const s = kind + ' | ' + __alcSite(); const e = S[s] || (S[s] = [0, 0]); e[0] += 16; e[1] += bytes * 16; }
  }
  const isBuf = (x) => x && typeof x === 'object' && (x instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && x instanceof SharedArrayBuffer));
  for (const name of ['Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigUint64Array', 'DataView', 'ArrayBuffer']) {
    const C = self[name]; if (!C) continue;
    self[name] = new Proxy(C, { construct(t, a, nt) {
      const o = Reflect.construct(t, a, nt);
      if (name === 'ArrayBuffer') __alcNote('new ArrayBuffer', o.byteLength);
      else if (isBuf(a[0])) __alcNote('new ' + name + ' (view)', 0);
      else __alcNote('new ' + name, o.byteLength);
      return o;
    } });
  }
  const TA = Object.getPrototypeOf(Uint8Array.prototype);
  const wrap = (obj, m, kind, size) => { const f = obj[m]; if (!f) return; obj[m] = function __alcWrap(...a) { const r = f.apply(this, a); __alcNote(kind, size(r, a)); return r; }; };
  wrap(TA, 'slice', 'typed.slice', (r) => r.byteLength);
  wrap(TA, 'subarray', 'typed.subarray (view)', () => 0);
  wrap(ArrayBuffer.prototype, 'slice', 'ArrayBuffer.slice', (r) => r.byteLength);
  if (typeof self.postMessage === 'function' && typeof document === 'undefined') wrap(self, 'postMessage', 'postMessage', (r, a) => (a[0] && a[0].byteLength) || 0);
  if (self.MessagePort) wrap(MessagePort.prototype, 'postMessage', 'port.postMessage', (r, a) => (a[0] && a[0].byteLength) || 0);
  if (self.WebSocket) wrap(WebSocket.prototype, 'send', 'ws.send', (r, a) => (a[0] && a[0].byteLength) || 0);
  if (self.Promise) { const P = self.Promise; self.Promise = new Proxy(P, { construct(t, a, nt) { __alcNote('new Promise', 0); return Reflect.construct(t, a, nt); } }); }
  wrap(self, 'setTimeout', 'setTimeout', () => 0);
  const _f = self.fetch && self.fetch.bind(self);
  setInterval(() => {
    if (!dirty || !_f) return; dirty = 0;
    const es = Object.entries(S), top = [...es.sort((x, y) => y[1][1] - x[1][1]).slice(0, 25), ...es.sort((x, y) => y[1][0] - x[1][0]).slice(0, 15)];
    _f(URLR + '?t=' + TAG, { method: 'POST', body: JSON.stringify({ tag: TAG, kinds: K, sites: Object.fromEntries(top) }) }).catch(() => {});
  }, 2000);
}
const ALC = {}, BLOB = {}; // latest census report per realm; decoded Worker source per realm (to map stack columns)
const CENSUS_URL = 'http://localhost:8150/__alc';
// WK-GC w: inside the kernel Worker, wait for the test's go (/__cmd), then a bare WebSocket takes SIZE_MB and drops it
const WSRX = `(function(){var T=${SIZE_MB << 20};var tk=setInterval(function(){fetch('http://localhost:8150/__cmd').then(function(r){return r.text();}).then(function(t){if(t!=='ws')return;var got=0;var ws=new WebSocket('ws://localhost:8152/');ws.binaryType='arraybuffer';ws.onmessage=function(m){got+=m.data.byteLength;if(got>=T){ws.close();fetch('http://localhost:8150/__wsdone?b='+got);}};}).catch(function(){});},400);})();`;
let CMD = '', WSDONE = 0;
const inj = (tag) => '(' + __alcCensus.toString() + ')(' + JSON.stringify(tag) + ',' + JSON.stringify(CENSUS_URL) + ');';
function injectWorker(s, call, tag, code = inj(tag)) { // put the census first in the inline Worker source (a "..." literal); keep the decoded text
  const head = call + '("/*unkernel-worker:', i = s.indexOf(head); if (i < 0 || s.indexOf(head, i + 1) >= 0) throw new Error('worker literal not found once: ' + call);
  const q = i + call.length + 1; let j = q + 1; while (s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
  const m = s.indexOf('*/', q) + 2, out = s.slice(0, m) + JSON.stringify(code).slice(1, -1) + s.slice(m);
  BLOB[tag] = new Function('return ' + out.slice(q, j + 1 + (out.length - s.length)))();
  return out;
}
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (u.pathname === '/__idl') { IDLE = +u.searchParams.get('n') || 0; res.writeHead(204); res.end(); return; }
  if (u.pathname === '/__cmd') { res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }); res.end(CMD); CMD = ''; return; }
  if (u.pathname === '/__wsdone') { WSDONE = +u.searchParams.get('b') || 1; res.writeHead(204); res.end(); return; }
  if (u.pathname === '/__alc') { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { try { ALC[u.searchParams.get('t')] = JSON.parse(b); } catch (e) {} res.writeHead(204); res.end(); }); return; }
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  if (u.pathname === '/unkernel.js') { // test only: the page accepts wss:// relays; let it use the local ws:// relay
    const a = "u.protocol !== 'wss:' || !u.hostname", s = fs.readFileSync(p, 'utf8');
    if (s.split(a).length !== 2) throw new Error('unkernel.js relay check not found');
    const out = s.replace(a, () => "(u.protocol !== 'wss:' && !(u.protocol === 'ws:' && u.hostname === 'localhost')) || !u.hostname");
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(out) }); res.end(out); return;
  }
  if (u.pathname === '/vendor/unkernel/web.mjs') {
    let s = fs.readFileSync(p, 'utf8');
    for (const [a, b] of [...IDL, ...(/q/.test(VARIANT) ? Q : []), ...(/f/.test(VARIANT) ? F : []), ...(/c/.test(VARIANT) ? C : [])]) { if (s.split(a).length !== 2) throw new Error('patch text not found once: ' + a.slice(0, 40)); s = s.replace(a, () => b); }
    if (VARIANT === 'a') { s = injectWorker(s, 'inlineWorkerUrl', 'kernel', inj('kernel') + IDLREP); s = injectWorker(s, 'inlineCpuUrl', 'cpu'); }
    else s = injectWorker(s, 'inlineWorkerUrl', 'idl', IDLREP + (VARIANT === 'w' ? WSRX : ''));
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
const wsx = new WebSocketServer({ port: RELAY + 1 }); // WK-GC w: plain binary stream, 16 KB messages, as fast as the socket drains
wsx.on('connection', (ws) => { let left = SIZE_MB << 20; const pump = () => { while (left > 0 && ws.bufferedAmount < (4 << 20)) { const n = Math.min(left, 16384); ws.send(Buffer.alloc(n, 0x62)); left -= n; } if (left > 0) setTimeout(pump, 2); }; pump(); });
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
      const want = /GET \/big(\d+)(?:r(\d+))?/.exec(b.subarray(5).toString()), total = (want ? +want[1] : SIZE_MB) << 20, head = Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${total}\r\nConnection: close\r\n\r\n`);
      let left = total; ws.send(wp(2, id, head));
      const rate = want && want[2] ? +want[2] * 1048576 : 0, t0 = Date.now(); // WARM1 round 2: /big64r4 = 64 MB at 4 MB/s
      const pump = () => {
        const cap = rate ? Math.max(0, Math.floor(rate * (Date.now() - t0) / 1000) - (total - left)) : Infinity;
        let sent = 0;
        while (left > 0 && ws.bufferedAmount < (4 << 20) && sent < cap) { const n = Math.min(left, chunk.length); ws.send(wp(2, id, chunk.subarray(0, n))); left -= n; sent += n; }
        if (left > 0) setTimeout(pump, rate ? 5 : 1); else ws.send(wp(4, id, [2]));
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
  const row = { v, runs: [] };
  // NET-GC2 round 2: a persistent profile, like a real Safari (and mem1): a throwaway context had no room for the OPFS swap disk,
  // and with no swap disk the kernel runs in the page (core.mjs), not in the Worker (web.mjs) the iPad uses (round 1's census)
  let ctx = null;
  try {
    ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'netgc-')), { viewport: { width: 1200, height: 800 } });
    if (v === 'a') await ctx.addInitScript(inj('page'));
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => say('[page error] ' + e.message));
    const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
    const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { lastScreen = s.slice(-300).replace(/\s+/g, ' '); say('---- terminal ----\n' + s.slice(-1200)); return null; } await p.waitForTimeout(250); } };
    await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&mem=384${v === 'warmg' ? '' : '&ukgc=off'}&wisp=${encodeURIComponent('ws://localhost:' + RELAY + '/')}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    const boot = await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000);
    if (!boot) throw new Error('no prompt');
    row.mode = (boot.match(/Kernel in [^\]\n]*|no swap disk[^\]\n]*/g) || ['?']).join('; ').slice(0, 90);
    await p.waitForTimeout(6000);
    const plan = /^warm/.test(v) ? [4, 64, 64] : /^r\d+$/.test(v) ? [SIZE_MB + v] : /^rmax$/.test(v) ? [SIZE_MB] : [SIZE_MB, SIZE_MB], b0 = web();
    for (let r = 0; r < plan.length; r++) {
      const MBR = parseInt(plan[r], 10), PATH = String(plan[r]), id = 'g' + (++seq);
      await p.evaluate(() => term.clear());
      await p.waitForTimeout(1500);
      const c0 = JSON.parse(JSON.stringify(ALC));
      const i0 = IDLE;
      const a = web(); let peak = a; const t0 = Date.now();
      const iv = setInterval(() => { const s = web(); if (s && peak && s.anon > peak.anon) peak = s; }, 250);
      let s = null;
      if (v === 'w') { WSDONE = 0; CMD = 'ws'; const t1 = Date.now(); while (!WSDONE && Date.now() - t1 < 120000) await p.waitForTimeout(100); s = `${id}-rc=${WSDONE ? 0 : 1}\n`; }
      else {
        const cmd = { k: 'dd if=/dev/zero bs=64k count=' + (SIZE_MB * 16) + ' 2>/dev/null | cat > /dev/null', i: 'n=0; while [ $n -lt 2000 ]; do usleep 1000; n=$((n+1)); done' }[v] || 'wget -q -O /dev/null http://netgc.test/big' + PATH;
        await p.evaluate((t) => send(t), `echo ${id}-a; ${cmd}; echo ${id}-rc=$?\r`);
        s = await until(new RegExp(id + '-rc=\\d+\\s*\\n'), 300000);
      }
      clearInterval(iv);
      const ms = Date.now() - t0, rc = s ? +(new RegExp(id + '-rc=(\\d+)').exec(s) || [0, -1])[1] : -1;
      const x = { rc, s: +(ms / 1000).toFixed(1), mb: MBR, mbs: +(MBR / (ms / 1000)).toFixed(1), anon0: a && a.anon, anonPeak: peak && peak.anon, dAnon: a && peak ? peak.anon - a.anon : null, perMB: a && peak ? +((peak.anon - a.anon) / MBR).toFixed(2) : null, pssPeak: peak && peak.pss };
      await p.waitForTimeout(700); x.idles = IDLE - i0; const e1 = web(); x.lvl = e1 && b0 ? e1.anon - b0.anon : null;
      if (v === 'a') { await p.waitForTimeout(4500); x.census = diff(c0, ALC); }
      row.runs.push(x); say(`[${TAG}] ${v} run ${r + 1}: ${JSON.stringify(x)}`);
    }
    if (/^warm/.test(v)) { await p.waitForTimeout(30000); const e2 = web(); row.after30 = e2 && b0 ? e2.anon - b0.anon : null; }
  } catch (e) { row.err = String(e && e.message || e) + (lastScreen ? ' | screen: ' + lastScreen.slice(-160) : ''); say('ERROR ' + v + ' ' + row.err); }
  if (ctx) await ctx.close().catch(() => {});
  rows.push(row);
}

function diff(a, b) { // census growth during one run, per realm: kinds [count, bytes], sampled sites [count, bytes]
  const o = {};
  for (const [t, r] of Object.entries(b)) {
    const z = a[t] || { kinds: {}, sites: {} }, d = { kinds: {}, sites: {} };
    for (const [k, v] of Object.entries(r.kinds || {})) { const w = z.kinds[k] || [0, 0]; if (v[0] > w[0]) d.kinds[k] = [v[0] - w[0], v[1] - w[1]]; }
    for (const [k, v] of Object.entries(r.sites || {})) { const w = z.sites[k] || [0, 0]; if (v[0] > w[0]) d.sites[k] = [v[0] - w[0], v[1] - w[1]]; }
    o[t] = d;
  }
  return o;
}
function where(tag, site) { // 'kind | frame < frame < frame' -> function name + 50 chars of source at the first frame
  const [kind, fr = ''] = site.split(' | ');
  const f = fr.split(' < ').map((x) => { const m = /^(?:at )?(.*?)[@ (]*((?:blob:)?https?:\/\/[^\s)]+?):(\d+):(\d+)\)?$/.exec(x); return m ? { fn: m[1] || '?', url: m[2], line: +m[3], col: +m[4] } : { fn: x.slice(0, 30) }; });
  const g = f[0] || {}; let src = null;
  if (g.url && g.url.startsWith('blob:')) src = BLOB[tag] || null;
  else if (g.url) { try { src = fs.readFileSync(path.join(root, new URL(g.url).pathname), 'utf8'); } catch (e) {} }
  const ln = src && g.line ? (src.split('\n')[g.line - 1] || '') : '';
  const code = ln ? ln.slice(Math.max(0, g.col - 25), g.col + 45).replace(/\s+/g, ' ') : '';
  return `${kind} @ ${f.map((x) => x.fn).join('<')}${g.url ? ' ' + (g.url.startsWith('blob:') ? tag : path.basename(new URL(g.url).pathname)) + ':' + g.line + ':' + g.col : ''}${code ? ' `' + code + '`' : ''}`;
}
const NAMES = { base: 'base (SDK as is)', q: 'q  ring-buffer TCP queue', f: 'f  frame pool', qf: 'qf both', a: 'a  census (instrumented, anon not comparable)', c: 'c  network wake-ups coalesced (1 ms)', r3: 'r3   64 MB at 3 MB/s (iPad-like), first transfer', r20: 'r20  64 MB at 20 MB/s, first transfer', rmax: 'rmax 64 MB unpaced (~120 MB/s), first transfer', warm: 'warm  4, 64, 64 MB in one tab, ?ukgc=off', warmg: 'warmg 4, 64, 64 MB, default GC bursts (2 MB)', w: 'w  bare WebSocket in the kernel Worker', k: 'k  guest pipe dd|cat (kernel CPU only)', i: 'i  2000 guest sleeps (idle/wake, per 64 MB = per run)' };
const avg = (r) => { const xs = r.runs.filter((x) => x.rc === 0 && x.perMB != null).map((x) => x.perMB); return xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : null; };
const base = rows.find((r) => r.v === 'base');
function census() { // per realm: allocated MB per MB received (buffers only), objects per MB (views, promises), top sites by bytes
  const ra = rows.find((r) => r.v === 'a'); if (!ra) return [];
  const runs = ra.runs.filter((x) => x.census); if (!runs.length) return ['FAIL census: no report from the page or the Workers'];
  const mb = SIZE_MB * runs.length, tot = {}, sites = {}, full = [];
  for (const x of runs) for (const [t, d] of Object.entries(x.census)) {
    const T = tot[t] || (tot[t] = {}); for (const [k, v] of Object.entries(d.kinds)) { const e = T[k] || (T[k] = [0, 0]); e[0] += v[0]; e[1] += v[1]; }
    for (const [k, v] of Object.entries(d.sites)) { const key = t + '\t' + k, e = sites[key] || (sites[key] = [0, 0]); e[0] += v[0]; e[1] += v[1]; }
  }
  const out = [];
  for (const [t, T] of Object.entries(tot)) {
    const by = Object.entries(T).sort((x, y) => y[1][1] - x[1][1] || y[1][0] - x[1][0]);
    const bytes = by.reduce((s, [k, v]) => s + (/view|Promise|setTimeout|postMessage|send/.test(k) ? 0 : v[1]), 0);
    out.push(`CENSUS ${t}: buffers ${(bytes / 1048576 / mb).toFixed(2)} MB per MB; ` + by.slice(0, 6).map(([k, v]) => `${k} ${Math.round(v[0] / mb)}/MB ${(v[1] / 1048576 / mb).toFixed(2)} MB/MB`).join(', '));
    for (const [k, v] of by) full.push(`kind ${t} ${k}: ${v[0]} allocs, ${(v[1] / 1048576).toFixed(1)} MB in ${mb} MB`);
  }
  const top = Object.entries(sites).sort((x, y) => y[1][1] - x[1][1]);
  for (const [k, v] of top) { const [t, s] = k.split('\t'); full.push(`site ${t} ${(v[1] / 1048576 / mb).toFixed(3)} MB/MB ${Math.round(v[0] / mb)}/MB ${where(t, s)} || ${s}`); }
  out.push(...top.filter(([, v]) => v[1] > 0).slice(0, 5).map(([k, v]) => { const [t, s] = k.split('\t'); return `SITE ${t} ${(v[1] / 1048576 / mb).toFixed(2)} MB/MB: ${where(t, s)}`.slice(0, 300); }));
  const cnt = Object.entries(sites).sort((x, y) => y[1][0] - x[1][0]).filter(([k]) => /view|Promise|setTimeout/.test(k)).slice(0, 2);
  out.push(...cnt.map(([k, v]) => { const [t, s] = k.split('\t'); return `SITE ${t} ${Math.round(v[0] / mb)} objects/MB: ${where(t, s)}`.slice(0, 300); }));
  fs.writeFileSync('netgc-census.txt', full.join('\n') + '\n'); say(full.join('\n'));
  return out;
}
const sum = ['=== SUMMARY ===', `[${TAG}] NET-GC: guest wget ${SIZE_MB} MB via a local Wisp relay, ?ukgc=off, 2 runs per variant; anon = web process anonymous PSS growth (peak - before) per MB`,
  ...rows.map((r) => `${r.err || r.runs.some((x) => x.rc !== 0) ? 'FAIL' : 'OK  '} ${NAMES[r.v] || r.v}: ${avg(r)} MB/MB (${r.runs.map((x) => `+${x.dAnon} MB, ${x.s} s, ${x.mbs} MB/s, ${x.idles} idles, peak PSS ${x.pssPeak}`).join(' | ')})${/^warm/.test(r.v) ? ' levels vs start: ' + r.runs.map((x) => x.mb + ' MB +' + x.lvl).join(', ') + ', 30 s idle +' + r.after30 : ''}${r.mode ? ' [' + r.mode.slice(0, 22) + ']' : ''}${r.err ? ' ERR ' + r.err : ''}`),
  `RESULT garbage per MB: ${rows.map((r) => r.v + ' ' + avg(r)).join(', ')} (gain wanted: a variant <= base / 2)`,
  ...census(),
].join('\n');
say(sum);
fs.writeFileSync('netgc-summary.txt', sum + '\n');
wss.close(); wsx.close(); srv.close();
process.exit(0);
