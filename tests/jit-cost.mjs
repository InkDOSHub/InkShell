// Item JIT-BRIEF (owner 21/12: "testar a ferramenta e otimizar ela"; manager: measurement only, no change to the vendored JIT).
// tests/jit-cost/bench.c, the same C three ways: in the page's Linux under the engine's JIT (aarch64), as plain WebAssembly in
// the same browser page, natively on the runner (x86-64, NATIVE env) and natively on an arm64 runner (ARM env). Per class the
// ratio guest / wasm and guest / native says where the engine's 20-70x goes.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
const BROWSER = process.env.BROWSER === 'webkit' ? webkit : chromium; // JIT-BRIEF-WK: WebKit (JavaScriptCore, the iPhone's engine)

const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8153;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

// VARIANTS: jit, nojit (?ukjit=0), jit2, each may end in @QUERY (jit2@jittail=0: no tail calls, as on the iPhone)
// usage: VARIANTS=jit,nojit GUEST_B64=ba64.b64 WASM=b.wasm NATIVE="B 0 ...;B 1 ..." ARM="..." node tests/jit-cost.mjs
const NAMES = ['alu loop', 'load/store', 'byte loop (memcmp-like)', 'atomic add (ldaxr/stlxr)', 'atomic load (ldar)', 'call/return', 'indirect call', 'unpredictable branch'];
const VARIANTS = (process.env.VARIANTS || 'jit').split(',');
const parseB = (t) => { const r = {}; for (const m of String(t || '').matchAll(/B (\d+) (\d+) (\d+)/g)) r[+m[1]] = +m[3] / +m[2]; return r; }; // ns per iteration
const HOPS = { k_jump_alu_64: 0.1723, k_jump_alu_512: 0.1911 }; // jumps to another module per guest instruction, counted by the stats build
const checks = [], cols = {}, shapes = {}; let err = '';
const last = (o, k = 3) => o.trim().split('\n').filter(Boolean).slice(-k).join(' | ').slice(0, 600);
const ok = (name, pass, i) => { checks.push({ name, pass: !!pass }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`); };
cols.native = parseB(process.env.NATIVE); cols.arm = parseB(process.env.ARM);
let ctx = null;
try {
  for (const v of VARIANTS) {
    ctx = await BROWSER.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-')), { headless: process.env.HEADED !== '1', viewport: { width: 1280, height: 900 } });
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
    p.on('dialog', (d) => d.accept().catch(() => {}));
    const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; const t = l.translateToString(true); s += (l.isWrapped ? '' : '\n') + t; } return s; });
    let n = 0;
    const run = async (cmd, ms) => {
      const k = ++n, t0 = Date.now();
      await p.evaluate(() => term.clear());
      await p.evaluate((t) => send(t), `clear; ${cmd}; echo JC${k}-$((1+1))E\r`);
      let out = '';
      for (;;) { out = await screen(); if (out.includes(`JC${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
      return { out: out.slice(0, Math.max(0, out.indexOf(`JC${k}-2E`)) || undefined), s: Math.round((Date.now() - t0) / 100) / 10 };
    };
    await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0${v === 'nojit' ? '&ukjit=0' : ''}${v.startsWith('jit2') ? '&jit2=1' : '&jit2=0'}${v.includes('@') ? '&' + v.slice(v.indexOf('@') + 1) : ''}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
    await p.waitForTimeout(3000);
    for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
    if (v === 'jit2') { await p.waitForFunction(() => window.__uk && window.__uk.jit2, null, { timeout: 20000 }).catch(() => {}); const k = await p.evaluate(() => (window.__uk && window.__uk.jit2) || ''); ok('jit2: the JIT2 kernel booted', /\+\d+p /.test(k), k || 'window.__uk.jit2 unset: the JIT1 kernel ran'); }
    if (v === VARIANTS[0]) { // plain WebAssembly in the same page (main thread), once
      const bytes = [...fs.readFileSync(process.env.WASM || 'b.wasm')];
      const w = await p.evaluate(async (b) => {
        const lines = []; const memory = new WebAssembly.Memory({ initial: 4 });
        const { instance } = await WebAssembly.instantiate(new Uint8Array(b), { env: { memory, now_ns: () => BigInt(Math.round(performance.now() * 1e6)), report: (id, it, ns) => lines.push(`B ${id} ${it} ${ns}`) } });
        instance.exports.run_benches(); return lines.join('\n');
      }, bytes);
      cols.wasm = parseB(w); ok('wasm in the page', Object.keys(cols.wasm).length === 8, w.replace(/\n/g, ' | '));
    }
    const b64 = fs.readFileSync(process.env.GUEST_B64 || 'ba64.b64', 'utf8').trim();
    await run('rm -f /tmp/b.b64', 20000);
    for (let i = 0; i < b64.length; i += 600) await run(`echo ${b64.slice(i, i + 600)} >> /tmp/b.b64`, 20000);
    const put = await run('base64 -d /tmp/b.b64 | gunzip > /tmp/jcbench && chmod +x /tmp/jcbench && echo RC=0', 30000);
    ok(`${v}: bench in the guest`, /RC=0/.test(put.out), last(put.out, 1));
    const g = await run('/tmp/jcbench > /tmp/jc.txt 2>&1; echo RC=$?; cat /tmp/jc.txt', 3600000);
    cols[v] = parseB(g.out);
    ok(`${v}: guest benches`, Object.keys(cols[v]).length === 8, `${g.s} s ${last(g.out, 9).replace(/\n/g, ' | ')}`);
    // JIT-HOPS: the same five-instruction block left by a branch that is never or always taken (tests/jit-split/shape.py). The
    // always-taken ones chain from module to module; how often is the engine's own count (HOPS), the same in every browser.
    if (process.env.SHAPE_B64) {
      const sb = fs.readFileSync(process.env.SHAPE_B64, 'utf8').trim();
      await run('rm -f /tmp/s.b64', 20000);
      for (let i = 0; i < sb.length; i += 600) await run(`echo ${sb.slice(i, i + 600)} >> /tmp/s.b64`, 20000);
      await run('base64 -d /tmp/s.b64 | gunzip > /tmp/jcshape && chmod +x /tmp/jcshape', 30000);
      const all = {};
      for (let r = 0; r < 3; r++) for (const m of (await run('/tmp/jcshape', 600000)).out.matchAll(/SH (k_\w+) (\d+) ps/g)) (all[m[1]] ||= []).push(+m[2] / 1000);
      shapes[v] = Object.fromEntries(Object.entries(all).map(([k, a]) => [k, a.sort((x, y) => x - y)[a.length >> 1]]));
      ok(`${v}: shape bench`, Object.keys(all).length === 12 && Object.values(all).every((a) => a.length === 3), `${Object.keys(all).length} shapes`);
    }
    await ctx.close(); ctx = null;
  }
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
const f = (x) => x == null ? '-' : x < 10 ? x.toFixed(2) : String(Math.round(x));
const r = (a, b) => a && b ? (a / b).toFixed(1) + 'x' : '-';
console.log('\n=== SUMMARY ===');
console.log(`[CI-${process.env.BROWSER === 'webkit' ? 'WebKit' : 'Chromium'}] JIT-BRIEF microbenches: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
console.log('ns per iteration (smaller is better); ratios = how many times slower than wasm / native arm64 (smaller is better)');
console.log(`class | native x86 | native arm64 | wasm (page) | ${VARIANTS.join(' | ')} | ${VARIANTS[0]} / wasm | ${VARIANTS[0]} / arm64`);
for (let i = 0; i < 8; i++) console.log(`${NAMES[i]} | ${f(cols.native[i])} | ${f(cols.arm[i])} | ${f(cols.wasm?.[i])} | ${VARIANTS.map((v) => f(cols[v]?.[i])).join(' | ')} | ${r(cols[VARIANTS[0]]?.[i], cols.wasm?.[i])} | ${r(cols[VARIANTS[0]]?.[i], cols.arm[i])}`);
if (Object.keys(shapes).length) {
  const V = Object.keys(shapes);
  console.log(`JIT-HOPS shapes, ns per guest instruction, median of 3 (smaller is better)\nshape | ${V.join(' | ')}`);
  for (const k of Object.keys(shapes[V[0]])) console.log(`${k} | ${V.map((v) => f(shapes[v][k])).join(' | ')}`);
  for (const [k, h] of Object.entries(HOPS)) console.log(`ns per jump to another module (${k} against k_fall, ${h} jumps per instruction; smaller is better) | ${V.map((v) => f((shapes[v][k] - shapes[v][k.replace('jump', 'fall')]) / h)).join(' | ')}`);
}
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
if (ctx) await ctx.close();
srv.close();
process.exit(pass ? 0 : 1);
