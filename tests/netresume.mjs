// Item NET-RESUME (owner 5/12: "big downloads must work, even with a hiccup"): the relay (Cloudflare free plan) can drop a
// long session (~200 MB of CPU budget). The guest's wget wrapper (overlay/usr/local/bin/wget) continues with -c (HTTP Range).
// Test: a local Wisp relay that DROPS the WebSocket every DROP_MB sent per session, serving a deterministic SIZE_MB file
// with Range support. The guest runs a plain "wget -O ~/r.bin URL"; the file's sha256 must match, after >= 1 drop.
// Also: wget -O - (stdout) is passed through unchanged (bytes counted).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { webkit, chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const SIZE = +(process.env.SIZE_MB || 240) << 20, DROP = +(process.env.DROP_MB || 80) << 20;
const PORT = 8160, RELAY = 8161;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = [];
const done = (lines) => { const s = ['=== SUMMARY ===', ...lines].join('\n'); say(s); fs.writeFileSync('netresume-summary.txt', s + '\n'); };

// deterministic content: block k (16 KB) = bytes (k*7 + i) & 255, first 4 bytes = k
const BL = 16384;
const block = (k) => { const b = Buffer.alloc(BL); for (let i = 0; i < BL; i++) b[i] = (k * 7 + i) & 255; b.writeUInt32LE(k, 0); return b; };
const slice = (a, n) => { const k = Math.floor(a / BL), o = a % BL; return block(k).subarray(o, Math.min(BL, o + n)); };
const h = crypto.createHash('sha256'); for (let k = 0; k < SIZE / BL; k++) h.update(block(k)); const SHA = h.digest('hex');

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

// local Wisp v1 relay: host resume.test serves /f (SIZE bytes, Range ok); every session is dropped after DROP bytes sent
const wss = new WebSocketServer({ port: RELAY });
const wp = (t, id, body) => { const b = Buffer.alloc(5 + body.length); b[0] = t; b.writeUInt32LE(id, 1); Buffer.from(body).copy(b, 5); return b; };
let DROPS = 0, RANGES = 0;
wss.on('connection', (ws) => {
  const c = Buffer.alloc(4); c.writeUInt32LE(1024); ws.send(wp(3, 0, c));
  const st = new Map(); let sent = 0, dead = false;
  const tx = (b) => { if (dead) return; ws.send(b); sent += b.length; if (sent >= DROP) { dead = true; DROPS++; say(`relay: dropping the session after ${sent >> 20} MB (drop ${DROPS})`); ws.terminate(); } };
  ws.on('message', (d) => {
    const b = Buffer.from(d); if (b.length < 5 || dead) return;
    const id = b.readUInt32LE(1);
    if (b[0] === 1) { const host = b.subarray(8).toString(); if (host !== 'resume.test') { ws.send(wp(4, id, [0x42])); return; } st.set(id, { req: '', on: false }); }
    else if (b[0] === 2 && st.get(id) && !st.get(id).on) {
      const s = st.get(id); s.req += b.subarray(5).toString('latin1'); if (!s.req.includes('\r\n\r\n')) return; s.on = true;
      const SZ = /GET \/s /.test(s.req) ? 4 << 20 : SIZE; // /s = a small 4 MB file (A), /f = the big one
      const r = /\r\nrange:\s*bytes=(\d+)-/i.exec(s.req), a = r ? Math.min(+r[1], SZ) : 0; if (r) RANGES++;
      const head = r ? `HTTP/1.1 206 Partial Content\r\nContent-Range: bytes ${a}-${SZ - 1}/${SZ}\r\nContent-Length: ${SZ - a}\r\nConnection: close\r\n\r\n`
        : `HTTP/1.1 200 OK\r\nAccept-Ranges: bytes\r\nContent-Length: ${SZ}\r\nConnection: close\r\n\r\n`;
      tx(wp(2, id, Buffer.from(head))); let pos = a;
      const pump = () => {
        while (!dead && pos < SZ && ws.bufferedAmount < (4 << 20) && st.has(id)) { const x = slice(pos, BL); tx(wp(2, id, x)); pos += x.length; }
        if (dead || !st.has(id)) return; if (pos < SZ) setTimeout(pump, 1); else ws.send(wp(4, id, [2]));
      };
      pump();
    } else if (b[0] === 4) st.delete(id);
  });
});

let ctx = null, ok = false;
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'nr-')), { viewport: { width: 1200, height: 800 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(500); } };
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&wisp=${encodeURIComponent('ws://localhost:' + RELAY + '/')}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000)) throw new Error('no prompt');
  await p.waitForTimeout(5000);
  const sh = async (cmd, id, ms) => { await p.evaluate(() => term.clear()); await p.waitForTimeout(800); await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`); const s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms); if (!s) throw new Error(id + ': no end'); return s; };
  const sW = await sh('echo W=$(command -v wget) X', 'w', 60000);
  const W = (/W=(\S+) X/.exec(sW.split('\n').filter((l) => !/echo/.test(l)).join('\n')) || [])[1];
  out.push(`${W === '/usr/local/bin/wget' ? 'OK  ' : 'FAIL'} wrapper installed: wget = ${W}`);
  // A: stdout passes through (no resume): the 4 MB file counted
  const sA = await sh(`echo A=$(wget -q -O - http://resume.test/s 2>/dev/null | wc -c) X`, 'a', 120000);
  const A = +((/A=(\d+) X/.exec(sA)) || [0, -1])[1];
  out.push(`${A === 4194304 ? 'OK  ' : 'FAIL'} A stdout pass-through: ${A} bytes`);
  // B: a big download to a file, dropped every ${DROP >> 20} MB: the wrapper continues; sha256 must match
  const d0 = DROPS, r0 = RANGES, t0 = Date.now();
  const sB = await sh(`rm -f ~/r.bin; wget -O ~/r.bin http://resume.test/f 2>/tmp/wg; echo RC=$? SZ=$(stat -c %s ~/r.bin) H=$(sha256sum ~/r.bin | cut -c1-64) CONT=$(grep -c continuing /tmp/wg); tail -n 3 /tmp/wg | tr '\\n' '|' | cut -c1-200; echo; rm -f ~/r.bin`, 'b', 900000);
  const s = (Date.now() - t0) / 1000, g = (k) => { const m = [...sB.matchAll(new RegExp(k + '=([^\\s$]\\S*)', 'g'))]; return m.length ? m[m.length - 1][1] : undefined; };
  const okB = g('RC') === '0' && +g('SZ') === SIZE && g('H') === SHA && DROPS > d0 && RANGES > r0;
  out.push(`${okB ? 'OK  ' : 'FAIL'} B ${SIZE >> 20} MB to a file over a relay dropped every ${DROP >> 20} MB: rc=${g('RC')} size=${g('SZ')} sha256 ${g('H') === SHA ? 'match' : 'MISMATCH'}`);
  out.push(`     drops=${DROPS - d0} range requests=${RANGES - r0} wrapper continues=${g('CONT')} time=${s.toFixed(0)} s (${((SIZE >> 20) / s).toFixed(1)} MB/s) [${TAG}]`);
  if (!okB) out.push('     wget said: ' + ((/\n([^\n]*\|[^\n]*)\n/.exec(sB) || [])[1] || '?').slice(0, 200));
  ok = W === '/usr/local/bin/wget' && A === 4194304 && okB;
} catch (e) { out.push('FAIL ' + (e && e.message || e)); }
if (ctx) await ctx.close().catch(() => {});
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'}`);
done(out);
process.exit(ok ? 0 : 1);
