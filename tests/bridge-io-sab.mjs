// BRIDGE-IO, WebKit part (measure only): the cost of the page <-> program Worker channel of inkwasi.js alone (no guest, no kernel): (round 1)
// a Worker (the program) sends requests over a SharedArrayBuffer with Atomics.wait, the page answers with Atomics.waitAsync, exactly as
// runShared / inkwasi-worker.js do: data.slice in, a fresh reply array copied into the SAB, the worker slices it out and copies it into a
// WebAssembly.Memory. 32 MB moved in pieces of 64 KiB .. 2 MiB, plus 2000 empty calls (the fixed cost per call).
// node tests/bridge-io-sab.mjs   (BROWSER=webkit|chromium)
import http from 'node:http';
import fs from 'node:fs';
import { appendFileSync } from 'node:fs';
import pw from 'playwright';

const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const srv = http.createServer((req, res) => {
  const h = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' };
  res.writeHead(200, { ...h, 'content-type': 'text/html' }); res.end('<!doctype html><meta charset=utf-8><title>bridge-io-sab</title>');
}).listen(0);
const port = srv.address().port;
const br = await (WK ? pw.webkit : pw.chromium).launch();
const page = await br.newPage();
page.on('pageerror', (e) => console.log('[page error] ' + e.message));
await page.goto(`http://localhost:${port}/`);
const r = await page.evaluate(async () => {
  const o = { iso: self.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function' && typeof Atomics.waitAsync === 'function' };
  if (!o.iso) return o;
  const HDR = 128, BUF = 2 << 20, sab = new SharedArrayBuffer(HDR + BUF), ctl = new Int32Array(sab, 0, 8), data = new Uint8Array(sab, HDR);
  const wsrc = `
    onmessage = (e) => {
      const { sab, jobs } = e.data, ctl = new Int32Array(sab, 0, 8), data = new Uint8Array(sab, 128), mem = new WebAssembly.Memory({ initial: 64 }), m8 = new Uint8Array(mem.buffer), res = [];
      for (const [chunk, count] of jobs) {
        const t = performance.now(); let bytes = 0;
        for (let i = 0; i < count; i++) {
          ctl[3] = chunk; Atomics.store(ctl, 0, 1); Atomics.notify(ctl, 0);
          while (Atomics.load(ctl, 0) !== 2) Atomics.wait(ctl, 0, 1, 1000);
          const n = ctl[6], out = n > 0 ? data.slice(0, n) : null;
          Atomics.store(ctl, 0, 0); Atomics.notify(ctl, 0);
          if (out) { m8.set(out, 0); bytes += n; }
        }
        res.push([chunk, count, performance.now() - t, bytes]);
      }
      postMessage(res);
    };`;
  const w = new Worker(URL.createObjectURL(new Blob([wsrc], { type: 'text/javascript' })));
  const reply = new Uint8Array(BUF).fill(7); // the guest's answer (a fresh array in the real bridge: one copy, same cost class)
  const jobs = [[0, 2000], ...[65536, 262144, 1048576, 2097152].map((c) => [c, Math.round(32 * 1048576 / c)])];
  let busy = 0;
  let fin = false; const done = new Promise((res) => { w.onmessage = (e) => { fin = true; res(e.data); }; });
  w.postMessage({ sab, jobs });
  let hostMs = 0, calls = 0;
  for (;;) {
    const s = Atomics.load(ctl, 0);
    if (s !== 1) { const a = Atomics.waitAsync(ctl, 0, s, 50); if (a.async) await a.value; if (fin) break; continue; }
    const t = performance.now(), outLen = Math.min(ctl[3], BUF), d = ctl[4] ? data.slice(0, ctl[4]) : null; // data.slice in (nothing here: reads)
    const rep = outLen ? reply.slice(0, outLen) : null; // the reply array
    if (rep) data.set(rep); ctl[6] = rep ? rep.length : 0;
    hostMs += performance.now() - t; calls++;
    Atomics.store(ctl, 0, 2); Atomics.notify(ctl, 0);
  }
  o.res = await done; o.hostMs = hostMs; o.calls = calls;
  // floor: the same 32 MB copied page-local in 1 MiB pieces (memcpy speed)
  const a = new Uint8Array(1048576), b = new Uint8Array(1048576), t = performance.now(); for (let i = 0; i < 32; i++) b.set(a); o.memcpy = performance.now() - t;
  return o;
});
await br.close(); srv.close();
const out = ['=== SUMMARY ==='];
let fail = 0;
if (!r.iso || !r.res) { out.push(`FAIL [${TAG}] no cross-origin isolation / SharedArrayBuffer / Atomics.waitAsync (${JSON.stringify(r)})`); fail = 1; }
else {
  out.push('OK   [' + TAG + '] SAB channel measured (page host + Worker program, as inkwasi.js runShared)');
  const f = (x) => (x >= 100 ? x.toFixed(0) : x.toFixed(2));
  const ping = r.res[0], perCall = ping[2] / ping[1];
  out.push(`[${TAG}] empty call round trip: ${f(perCall * 1000)} us (${ping[1]} calls, ${f(ping[2])} ms)`);
  const rows = r.res.slice(1).map(([c, n, ms, bytes]) => ({ c, n, ms, mbps: bytes / 1048576 / (ms / 1000), copy: ms - n * perCall }));
  for (const x of rows) out.push(`[${TAG}] 32 MB in ${x.n} x ${x.c / 1024} KiB pieces: ${f(x.ms)} ms = ${x.mbps.toFixed(0)} MB/s (fixed ${f(x.n * perCall)} ms + copies ${f(Math.max(0, x.copy))} ms)`);
  out.push(`[${TAG}] page memcpy floor 32 MB (1 MiB pieces): ${f(r.memcpy)} ms = ${(32 / (r.memcpy / 1000)).toFixed(0)} MB/s; host copy time ${f(r.hostMs)} ms over ${r.calls} calls`);
  const s64 = rows[0], s1m = rows[2];
  out.push(`channel alone: 64 KiB pieces ${s64.mbps.toFixed(0)} MB/s vs 1 MiB pieces ${s1m.mbps.toFixed(0)} MB/s (${(s1m.mbps / s64.mbps).toFixed(1)}x): the SAB channel is ${s1m.mbps > 800 ? 'not' : ''} the limit of the read`);
}
const text = out.join('\n'); console.log(text);
fs.writeFileSync('bridge-io-sab-summary.txt', text + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
process.exit(fail);
