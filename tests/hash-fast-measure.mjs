// HASH-FAST step 1 (measure first): in the CI browsers (WebKit, Chromium), 32 MB:
//  - WebCrypto crypto.subtle.digest SHA-256 (native SHA code of the browser),
//  - the cost the fast path adds: the bytes copied in 1 MB chunks through a SharedArrayBuffer and gathered on the other side,
//  - the catalog hashsum.wasm (sha256sum today) on the same bytes, through a minimal in-page WASI (an in-memory file).
// Go on with HASH-FAST only if WebCrypto + copies is >= 3x faster than hashsum.wasm. node tests/hash-fast-measure.mjs HASHSUM_WASM
import http from 'node:http';
import fs from 'node:fs';
import pw from 'playwright';

const wasm = fs.readFileSync(process.argv[2]);
const html = '<!doctype html><meta charset=utf-8><title>hash-fast</title>';
const srv = http.createServer((req, res) => {
  const h = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' };
  if (req.url.startsWith('/hashsum.wasm')) { res.writeHead(200, { ...h, 'content-type': 'application/wasm' }); res.end(wasm); return; }
  res.writeHead(200, { ...h, 'content-type': 'text/html' }); res.end(html);
}).listen(0);
const port = srv.address().port;

async function measure(MB) {
  const n = MB * 1048576, data = new Uint8Array(n);
  for (let i = 0, x = 1; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; data[i] = x >>> 24; }
  const hex = (b) => [...new Uint8Array(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
  const best = async (f, reps = 3) => { let m = 1e9, out; for (let i = 0; i < reps; i++) { const t = performance.now(); out = await f(); m = Math.min(m, performance.now() - t); } return [m, out]; };
  const r = { sab: typeof SharedArrayBuffer === 'function' && self.crossOriginIsolated === true };
  const [tc, dc] = await best(() => crypto.subtle.digest('SHA-256', data));
  r.webcrypto = tc; r.wcHex = hex(dc);
  const [t5] = await best(() => crypto.subtle.digest('SHA-512', data)); r.webcrypto512 = t5;
  // copies of the fast path: program memory -> SAB (1 MB at a time) -> host buffer
  const [tcopy] = await best(() => {
    const sab = new Uint8Array(r.sab ? new SharedArrayBuffer(1048576) : new ArrayBuffer(1048576)), acc = new Uint8Array(n);
    for (let o = 0; o < n; o += 1048576) { const k = Math.min(1048576, n - o); sab.set(data.subarray(o, o + k)); acc.set(sab.subarray(0, k), o); }
    return acc.length;
  });
  r.copy = tcopy;
  // hashsum.wasm with a minimal WASI: args sha256sum /f, preopen "/" = fd 3, the file = fd 4
  const mod = await WebAssembly.compileStreaming(fetch('/hashsum.wasm'));
  const runHash = () => {
    let mem, out = '', pos = 0; const enc = new TextEncoder(), args = ['sha256sum', '/f'].map((s) => enc.encode(s + '\0'));
    const dv = () => new DataView(mem.buffer), u8 = () => new Uint8Array(mem.buffer);
    class Exit { constructor(c) { this.c = c; } }
    const w = {
      args_sizes_get: (c, s) => { dv().setUint32(c, args.length, true); dv().setUint32(s, args.reduce((a, b) => a + b.length, 0), true); return 0; },
      args_get: (pp, b) => { for (const a of args) { dv().setUint32(pp, b, true); u8().set(a, b); pp += 4; b += a.length; } return 0; },
      environ_sizes_get: (c, s) => { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
      environ_get: () => 0,
      fd_prestat_get: (fd, b) => { if (fd !== 3) return 8; dv().setUint32(b, 0, true); dv().setUint32(b + 4, 1, true); return 0; },
      fd_prestat_dir_name: (fd, p) => { u8()[p] = 47; return 0; },
      path_open: (dfd, fl, p, l, of, rb, ri, ff, fdp) => { const name = new TextDecoder().decode(u8().slice(p, p + l)); if (name !== 'f') return 44; pos = 0; dv().setUint32(fdp, 4, true); return 0; },
      fd_fdstat_get: (fd, b) => { u8().fill(0, b, b + 24); u8()[b] = fd === 3 ? 3 : fd === 4 ? 4 : 2; return 0; },
      fd_fdstat_set_flags: () => 0, fd_close: () => 0,
      fd_seek: (fd, off, wh, np) => { if (fd !== 4) return 70; const o = Number(off); pos = wh === 0 ? o : wh === 1 ? pos + o : n + o; dv().setBigUint64(np, BigInt(pos), true); return 0; },
      fd_read: (fd, iov, cnt, nr) => {
        if (fd !== 4) { dv().setUint32(nr, 0, true); return 0; }
        let got = 0; for (let i = 0; i < cnt; i++) { const p = dv().getUint32(iov + 8 * i, true), l = dv().getUint32(iov + 8 * i + 4, true), k = Math.min(l, n - pos); u8().set(data.subarray(pos, pos + k), p); pos += k; got += k; if (k < l) break; }
        dv().setUint32(nr, got, true); return 0;
      },
      fd_write: (fd, iov, cnt, nw) => { let t = 0; for (let i = 0; i < cnt; i++) { const p = dv().getUint32(iov + 8 * i, true), l = dv().getUint32(iov + 8 * i + 4, true); out += new TextDecoder().decode(u8().slice(p, p + l)); t += l; } dv().setUint32(nw, t, true); return 0; },
      proc_exit: (c) => { throw new Exit(c); },
    };
    const inst = new WebAssembly.Instance(mod, { wasi_snapshot_preview1: new Proxy(w, { get: (o, k) => o[k] || (() => 52) }) });
    mem = inst.exports.memory;
    try { inst.exports._start(); } catch (e) { if (!(e instanceof Exit)) throw e; }
    return out;
  };
  const [th, ho] = await best(runHash);
  r.hashsum = th; r.hsHex = (ho.split(/\s/)[0] || '');
  return r;
}

const MB = 32, rows = [];
let fail = 0;
for (const name of ['webkit', 'chromium']) {
  const browser = await pw[name].launch();
  const page = await browser.newPage();
  await page.goto(`http://localhost:${port}/`);
  const r = await page.evaluate(measure, MB);
  await browser.close();
  const rate = (ms) => (MB / (ms / 1000)).toFixed(0) + ' MB/s';
  const same = r.wcHex === r.hsHex, gain = r.hashsum / (r.webcrypto + r.copy);
  if (!same) fail++;
  console.log(name, JSON.stringify(r));
  rows.push(`${same ? 'OK  ' : 'FAIL'} ${MB} MB [CI-${name === 'webkit' ? 'WebKit' : 'Chromium'}]: hashsum.wasm ${rate(r.hashsum)}, WebCrypto SHA-256 ${rate(r.webcrypto)} (SHA-512 ${rate(r.webcrypto512)}), copies ${rate(r.copy)} (SAB ${r.sab}); WebCrypto+copies = ${gain.toFixed(1)}x faster${same ? '' : '; digests differ'}`);
}
srv.close();
const sum = ['=== SUMMARY ===', 'HASH-FAST measure: sha256 of 32 MB in the page, best of 3', ...rows, 'go on if WebCrypto+copies >= 3x faster than hashsum.wasm'];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
process.exit(fail ? 1 : 0);
