// RUBY-FAST: the same ruby.wasm bench in Playwright WebKit (JavaScriptCore: BBQ -> OMG tiers with OSR, unlike V8's Liftoff -> TurboFan without OSR)
// with a minimal WASI shim in a Worker, plus the same bench on the runner's native ruby. [CI-WebKit]
// node tests/ruby-fast-wk.mjs LABEL=WASMFILE ...   (GitHub Actions only, .github/workflows/ruby-fast.yml)
import http from 'node:http';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const pw = await import(process.env.PW || 'playwright');
const BENCH = readFileSync(new URL('./ruby-fast-bench.rb', import.meta.url), 'utf8');
const names = ['loop', 'calls', 'string', 'hash', 'sort'];
const REPS = +(process.env.REPS || 2);
const cands = process.argv.slice(2).map((a) => { const [label, file] = a.split('='); return { label, file }; });

const WORKER = `
self.onmessage = async (ev) => {
  const { url, args } = ev.data;
  const out = []; let err = '';
  try {
    const t00 = performance.now();
    const m = await WebAssembly.compile(await (await fetch(url)).arrayBuffer());
    const tc = performance.now() - t00;
    let mem; const enc = new TextEncoder(), dec = new TextDecoder();
    const argv = ['ruby', ...args].map((a) => enc.encode(a + '\\0'));
    const V = () => new DataView(mem.buffer);
    class Exit extends Error { constructor(c) { super('exit ' + c); this.code = c; } }
    const wasi = {
      args_sizes_get: (c, s) => { V().setUint32(c, argv.length, true); V().setUint32(s, argv.reduce((a, b) => a + b.length, 0), true); return 0; },
      args_get: (av, buf) => { let p = buf; argv.forEach((a, i) => { V().setUint32(av + i * 4, p, true); new Uint8Array(mem.buffer, p, a.length).set(a); p += a.length; }); return 0; },
      environ_sizes_get: (c, s) => { V().setUint32(c, 0, true); V().setUint32(s, 0, true); return 0; },
      environ_get: () => 0,
      clock_time_get: (id, prec, ptr) => { const ns = id === 0 ? BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6)) : BigInt(Math.round(performance.now() * 1e6)); V().setBigUint64(ptr, ns, true); return 0; },
      clock_res_get: (id, ptr) => { V().setBigUint64(ptr, 1000n, true); return 0; },
      fd_write: (fd, iov, n, np) => { let tot = 0; for (let i = 0; i < n; i++) { const p = V().getUint32(iov + i * 8, true), l = V().getUint32(iov + i * 8 + 4, true); if (fd === 1 || fd === 2) out.push(dec.decode(new Uint8Array(mem.buffer, p, l), { stream: true })); tot += l; } V().setUint32(np, tot, true); return 0; },
      fd_read: (fd, iov, n, np) => { V().setUint32(np, 0, true); return 0; },
      fd_close: () => 0,
      fd_seek: () => 70,
      fd_fdstat_get: (fd, ptr) => { if (fd > 2) return 8; const v = V(); v.setUint8(ptr, 2); v.setUint16(ptr + 2, 0, true); v.setBigUint64(ptr + 8, 0xffffffffffffffffn, true); v.setBigUint64(ptr + 16, 0xffffffffffffffffn, true); return 0; },
      fd_fdstat_set_flags: () => 0,
      fd_filestat_get: (fd, ptr) => { if (fd > 2) return 8; new Uint8Array(mem.buffer, ptr, 64).fill(0); V().setUint8(ptr + 16, 2); return 0; },
      fd_prestat_get: () => 8,
      fd_prestat_dir_name: () => 8,
      random_get: (p, l) => { for (let o = 0; o < l; o += 65536) crypto.getRandomValues(new Uint8Array(mem.buffer, p + o, Math.min(65536, l - o))); return 0; },
      proc_exit: (c) => { throw new Exit(c); },
      sched_yield: () => 0,
      poll_oneoff: (i, o, n, ne) => { V().setUint32(ne, 0, true); return 0; },
    };
    const imp = { wasi_snapshot_preview1: new Proxy(wasi, { get: (t, k) => t[k] || (() => 52) }) };
    const inst = await WebAssembly.instantiate(m, imp);
    mem = inst.exports.memory;
    const t0 = performance.now(); let rc = 0;
    try { inst.exports._start(); } catch (e) { if (e instanceof Exit) rc = e.code; else { err = String(e && e.stack || e).slice(0, 400); rc = -1; } }
    postMessage({ rc, out: out.join(''), err, ms: performance.now() - t0, compile: tc });
  } catch (e) { postMessage({ rc: -2, out: out.join(''), err: String(e && e.stack || e).slice(0, 400), ms: 0 }); }
};`;

const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  if (u === '/') { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>rb</title>'); }
  if (u === '/w.js') { res.setHeader('content-type', 'text/javascript'); return res.end(WORKER); }
  const c = cands.find((x) => '/' + x.label + '.wasm' === u);
  if (!c) { res.statusCode = 404; return res.end(); }
  res.setHeader('content-type', 'application/wasm'); fs.createReadStream(c.file).pipe(res);
}).listen(0);
await new Promise((r) => srv.on('listening', r));
const base = 'http://127.0.0.1:' + srv.address().port;

const parse = (out) => Object.fromEntries(out.trim().split('\n').map((l) => l.split(' ')).filter((p) => p.length === 2 && /^\d+$/.test(p[1])).map(([k, v]) => [k, +v]));
const minr = (a, b) => { const r = {}; for (const k of names) r[k] = Math.min(a?.[k] ?? Infinity, b[k]); return r; };
let nat = null;
fs.writeFileSync('/tmp/rf-bench.rb', BENCH);
for (let i = 0; i < REPS; i++) nat = minr(nat, parse(execFileSync('ruby', ['/tmp/rf-bench.rb'], { encoding: 'utf8' })));

const browser = await pw.webkit.launch();
const page = await browser.newPage();
await page.goto(base + '/');
const run = (label, args) => page.evaluate(({ url, args }) => new Promise((ok) => {
  const w = new Worker('/w.js'); w.onmessage = (e) => { w.terminate(); ok(e.data); }; w.onerror = (e) => ok({ rc: -3, err: String(e.message), out: '', ms: 0 });
  w.postMessage({ url, args });
}), { url: base + '/' + label + '.wasm', args });
const res = {};
for (const c of cands) {
  let r = null, last = null;
  for (let i = 0; i < REPS; i++) {
    last = await run(c.label, ['--disable-gems', '-e', BENCH]);
    const x = parse(last.out);
    if (last.rc !== 0 || Object.keys(x).length < 5) { r = { error: `rc=${last.rc} ${(last.err || last.out).slice(-300)}` }; break; }
    r = minr(r, x);
  }
  if (!r.error) { const s = await run(c.label, ['--disable-gems', '-e', '1']); r.start = Math.round(s.ms); r.compile = Math.round(last.compile); }
  res[c.label] = r;
}
await browser.close(); srv.close();
console.log(JSON.stringify({ native: nat, ...res }, null, 1));
const x = (a, b) => (a / b).toFixed(1) + 'x';
const sum = ['=== SUMMARY ===', 'RUBY-FAST [CI-WebKit, ubuntu runner, Worker, --disable-gems]: ms (ratio to native ruby), best of ' + REPS, 'native: ' + names.map((k) => `${k} ${nat[k]}`).join(', ')];
for (const c of cands) {
  const w = res[c.label];
  if (w.error) { sum.push(`FAIL ${c.label}: ${w.error.replace(/\s+/g, ' ')}`); continue; }
  const g = Math.exp(names.reduce((a, k) => a + Math.log(w[k] / nat[k]), 0) / names.length);
  sum.push(`${c.label}: geo ${g.toFixed(2)}x | ` + names.map((k) => `${k} ${w[k]} (${x(w[k], nat[k])})`).join(', ') + ` | start ${w.start} ms, compile ${w.compile} ms`);
}
const text = sum.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + text + '\n```\n');
