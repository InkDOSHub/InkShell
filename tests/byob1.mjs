// item BYOB1 (measure only): does a "bring your own buffer" download (fetch body + ReadableStreamBYOBReader, one reused buffer)
// leave less JS garbage in WebKit than the WebSocket path the Wisp relay uses today (a new ArrayBuffer per message)?
// Round 2: paced at RATE MB/s (round 1 sent 200 MB in 0.8 s: ws +9 MB only); wsx = ws + a copy per message like the SDK's Wisp parse.
// Local servers only: HTTP /stream (chunked) and a WebSocket server sending 16 KB binary messages (like Wisp frames).
// Each mode runs in a fresh browser context, inside a Web Worker (where the kernel's network lives), MB MB received, no forced GC.
// Measured from /proc: web process PSS and its anonymous memory (smaps), baseline before vs peak during the transfer.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { WebSocketServer } from 'ws';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const MB = +(process.env.MB || 200), CHUNK = 16384, RATE = +(process.env.RATE || 20); // MB/s, like a real Wisp download
const PER_TICK = Math.round(RATE * 1048576 / 100); // bytes per 10 ms
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const block = Buffer.alloc(1 << 20); for (let i = 0; i < block.length; i++) block[i] = (i * 2654435761) >>> 24;

const PAGE = `<!doctype html><meta charset=utf-8><title>byob1</title><script>
const W = \`
onmessage = async (e) => {
  const keep = []; const { mode, url, wsurl, total } = e.data, t0 = performance.now(); let got = 0, msgs = 0, err = null, byob = 'n/a';
  try {
    if (mode === 'ws' || mode === 'wsx') {
      await new Promise((res, rej) => { const ws = new WebSocket(wsurl); ws.binaryType = 'arraybuffer';
        ws.onmessage = (m) => { got += m.data.byteLength; msgs++; if (mode === 'wsx') { const u = new Uint8Array(m.data), dv = new DataView(m.data); const c = u.slice(5); keep.push({ id: dv.getUint32(1, true), c }); if (keep.length > 8) keep.shift(); } if (got >= total) { ws.close(); res(); } };
        ws.onerror = () => rej(new Error('ws error')); ws.onclose = () => res(); });
    } else {
      const r = await fetch(url); const body = r.body;
      if (mode === 'byob') {
        let rd; try { rd = body.getReader({ mode: 'byob' }); byob = 'yes'; } catch (x) { byob = 'no: ' + x.message; throw x; }
        let buf = new ArrayBuffer(65536);
        for (;;) { const { value, done } = await rd.read(new Uint8Array(buf)); if (done) break; got += value.byteLength; msgs++; buf = value.buffer; }
      } else {
        const rd = body.getReader();
        for (;;) { const { value, done } = await rd.read(); if (done) break; got += value.byteLength; msgs++; }
      }
    }
  } catch (x) { err = String(x && x.message || x); }
  postMessage({ got, msgs, ms: Math.round(performance.now() - t0), err, byob });
};\`;
window.run = (cfg) => new Promise((res) => { const w = new Worker(URL.createObjectURL(new Blob([W], { type: 'text/javascript' }))); w.onmessage = (e) => res(e.data); w.postMessage(cfg); });
</script>`;

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/stream') {
    const n = +(u.searchParams.get('mb') || MB);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    let left = n * 1048576, off = 0;
    const pump = () => { let tick = 0; while (left > 0 && tick < PER_TICK) { const k = Math.min(CHUNK, left); const ok = res.write(block.subarray(off, off + k)); left -= k; tick += k; off = (off + k) % (block.length - CHUNK); if (!ok) { res.once('drain', pump); return; } } if (left > 0) setTimeout(pump, 10); else res.end(); };
    pump(); return;
  }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
}).listen(8140);
const wss = new WebSocketServer({ port: 8141 });
wss.on('connection', (ws) => {
  let left = MB * 1048576, off = 0;
  const pump = () => { let tick = 0; while (left > 0 && tick < PER_TICK) { if (ws.bufferedAmount > 4 << 20) break; const k = Math.min(CHUNK, left); ws.send(block.subarray(off, off + k)); left -= k; tick += k; off = (off + k) % (block.length - CHUNK); } if (left > 0) setTimeout(pump, 10); };
  pump();
});

function web() { // web process PSS + its anonymous memory (MB)
  const o = { pss: 0, anon: 0 };
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[2])) continue;
      const isWeb = WK ? /WebProcess/.test(m[2]) : /--type=renderer/.test(m[2]);
      if (!isWeb) continue;
      try {
        const s = fs.readFileSync('/proc/' + m[1] + '/smaps', 'utf8');
        let anon = false;
        for (const ln of s.split('\n')) {
          const h = /^[0-9a-f]+-[0-9a-f]+\s+\S+\s+\S+\s+\S+\s+(\d+)\s*(.*)$/.exec(ln);
          if (h) { anon = h[1] === '0' && !/^\//.test(h[2]); continue; }
          const p = /^Pss:\s+(\d+)/.exec(ln); if (p) { o.pss += +p[1] / 1024; if (anon) o.anon += +p[1] / 1024; }
        }
      } catch (e) {}
    }
  } catch (e) {}
  return { pss: Math.round(o.pss), anon: Math.round(o.anon) };
}

const rows = [];
const modes = (process.env.MODES || 'ws,wsx,fetch,byob,ws,wsx,fetch,byob').split(',');
for (const mode of modes) {
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'byob-')), {});
  const p = ctx.pages()[0] || await ctx.newPage();
  await p.goto('http://localhost:8140/');
  await p.waitForTimeout(1500);
  const base = web(); let peak = base;
  const iv = setInterval(() => { const s = web(); if (s.pss > peak.pss) peak = s; }, 200);
  let r;
  try { r = await Promise.race([p.evaluate((c) => window.run(c), { mode, url: 'http://localhost:8140/stream?mb=' + MB, wsurl: 'ws://localhost:8141/', total: MB * 1048576 }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout 60 s')), 60000))]); }
  catch (e) { r = { got: 0, msgs: 0, ms: 0, err: e.message, byob: '?' }; }
  clearInterval(iv);
  await p.waitForTimeout(1000); const end = web();
  const mb = r.got / 1048576;
  const row = { mode, mb: +mb.toFixed(0), s: +(r.ms / 1000).toFixed(1), msgs: r.msgs, base, peak, end, dPss: peak.pss - base.pss, dAnon: peak.anon - base.anon, perMB: +((peak.anon - base.anon) / Math.max(mb, 1)).toFixed(2), err: r.err, byob: r.byob };
  rows.push(row); say(JSON.stringify(row));
  await ctx.close();
}

const avg = (m, k) => { const xs = rows.filter((r) => r.mode === m && !r.err).map((r) => r[k]); return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null; };
const ok = (m) => rows.some((r) => r.mode === m && !r.err && r.mb >= MB * 0.99);
const byobRow = rows.find((r) => r.mode === 'byob') || {};
const sum = ['=== SUMMARY ===',
  `[${TAG}] BYOB1: ${MB} MB per run at ${RATE} MB/s, in a Web Worker, local servers, no forced GC (anon = web process anonymous PSS growth, peak - before)`,
  `${ok('byob') ? 'OK  ' : 'FAIL'} BYOB reader on a fetch body: ${byobRow.byob}${byobRow.err ? ' err ' + byobRow.err : ''}`,
  ...['ws', 'wsx', 'fetch', 'byob'].map((m) => `${ok(m) ? 'OK  ' : 'FAIL'} ${m.padEnd(5)} peak PSS +${avg(m, 'dPss')} MB, anon +${avg(m, 'dAnon')} MB (${rows.filter((r) => r.mode === m).map((r) => r.perMB).join(' / ')} MB anon per MB), ${rows.filter((r) => r.mode === m).map((r) => r.s + ' s').join(' / ')}`),
  `RESULT byob vs ws anon: ${avg('byob', 'dAnon')} vs ${avg('ws', 'dAnon')} MB (gain wanted: byob <= ws / 3)`,
].join('\n');
console.log(sum);
fs.writeFileSync('byob1-summary.txt', sum + '\n');
wss.close(); srv.close();
process.exit(0);
