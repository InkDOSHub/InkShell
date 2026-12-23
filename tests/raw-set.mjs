// Item RAW-SET (owner 22/12, the consistency scoreboard): unmodified Alpine programs in the page's Linux against the same
// packages run natively on the same machine (an arm64 runner), so the ratio is the engine's cost and not the CPU's.
// tests/raw-set/raw.sh runs on both sides (native: an Alpine container, its output in NATIVE); a row counts only if the
// output's checksum is the native one and the programs' sha256 are the same.
// VARIANTS: jit2, each may end in @QUERY (jit2@jittail=0&kwemu=seats=12: no tail calls, as on the iPhone, and an engine switch)
// usage: BROWSER=chromium PART=cpu|vk VARIANTS=jit2 REPS=3 NATIVE=native.txt HOST_BIN=lrhost node tests/raw-set.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const { chromium, webkit } = await import(process.env.PW || 'playwright');

const WK = process.env.BROWSER === 'webkit', TAG = WK ? '[CI-WebKit arm64]' : '[CI-Chromium arm64]';
const PART = process.env.PART || 'cpu', VARIANTS = (process.env.VARIANTS || 'jit2').split(','), REPS = +(process.env.REPS || 3);
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8157;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { ...REAL_HEADERS, 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

const checks = []; let err = '';
const ok = (name, pass, i) => { checks.push({ name, pass: !!pass }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`); };
const last = (o, k = 2) => o.trim().split('\n').filter(Boolean).slice(-k).join(' | ').slice(0, 300);
const med = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
// RAW name rep wall user sys rc:cksum | RAWVK scene rep fps | RAWSHA file sha | RAWIN corpus cksum size
const parse = (t) => {
  const r = { t: {}, sum: {}, sha: {}, vk: {}, corpus: '' };
  for (const m of t.matchAll(/^RAW (\w+) (\d+) ([\d.]+) ([\d.]+) ([\d.]+) (\d+):(\d+)/gm)) { (r.t[m[1]] ||= []).push(+m[3]); (r.sum[m[1]] ||= new Set()).add(`${m[6]}:${m[7]}`); }
  for (const m of t.matchAll(/^RAWSHA (\S+) ([0-9a-f]{16})/gm)) r.sha[m[1]] = m[2];
  for (const m of t.matchAll(/^RAWVK (\w+) (\d+) (\d+) rc 0/gm)) (r.vk[m[1]] ||= []).push(+m[3]);
  r.corpus = (/^RAWIN corpus (\d+ \d+)/m.exec(t) || [])[1] || '';
  return r;
};
const nat = parse(fs.readFileSync(process.env.NATIVE || 'native.txt', 'utf8')), cols = {}, notes = [];
let ctx = null;
try {
  for (const v of VARIANTS) {
    const [engine, query] = v.split('@');
    const args = WK || PART !== 'vk' ? [] : ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'];
    ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-')), { headless: process.env.HEADED !== '1', viewport: { width: 1280, height: 900 }, args });
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
    p.on('dialog', (d) => d.accept().catch(() => {}));
    const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; const t = l.translateToString(true); s += (l.isWrapped ? '' : '\n') + t; } return s; });
    let n = 0;
    const run = async (cmd, ms) => {
      const k = ++n, t0 = Date.now();
      await p.evaluate(() => term.clear());
      await p.evaluate((t) => send(t), `clear; ${cmd}; echo RS${k}-$((1+1))E\r`);
      let out = '', done = false;
      for (;;) { out = await screen(); done = out.includes(`RS${k}-2E`); if (done || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
      return { out: out.slice(0, Math.max(0, out.indexOf(`RS${k}-2E`)) || undefined), s: Math.round((Date.now() - t0) / 100) / 10, done };
    };
    const put = async (buf, file) => { // gzip + base64 in 600-character lines, checked by sha256 (a bad copy is reported and sent again)
      const b = zlib.gzipSync(buf, { level: 9 }).toString('base64'), want = crypto.createHash('sha256').update(buf).digest('hex');
      for (let k = 1; k <= 4; k++) {
        await run('rm -f /tmp/put.b64', 20000);
        for (let i = 0; i < b.length; i += 600) await run(`echo ${b.slice(i, i + 600)} >> /tmp/put.b64`, 20000);
        const r = await run(`base64 -d /tmp/put.b64 | gunzip > ${file}; sha256sum ${file}; wc -lc /tmp/put.b64`, 30000);
        if (r.out.includes(want)) { if (k > 1) notes.push(`${v}: ${file} arrived whole only on try ${k}`); return; }
        console.log(`PUT ${v} ${file} try ${k}: bad copy, ${b.length} characters in ${Math.ceil(b.length / 600)} lines sent; ${last(r.out, 4)}`);
        const ls = (await run('awk \'{ printf "%s:%s ", NR, length($0) }\' /tmp/put.b64', 20000)).out; console.log(`PUT lines: ${last(ls, 3)}`);
      }
      throw new Error(`could not copy ${file}`);
    };
    await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}${PART === 'vk' ? '&vk=1' : ''}${query ? '&' + query : ''}`);
    await mustBeIsolated(p);
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
    await p.waitForTimeout(3000);
    for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
    const kernel = (await run('uname -v; cat /proc/cmdline', 20000)).out.replace(/\s+/g, ' ').trim();
    const words = (/kwemu=([^&]*)/.exec(query || '') || ['', ''])[1].split('.').filter(Boolean);
    await p.waitForFunction(() => window.__uk && window.__uk.jit2, null, { timeout: 20000 }).catch(() => {}); // set once the engine is chosen: a slow page had not yet
    const jit2 = await p.evaluate(() => (window.__uk && window.__uk.jit2) || '');
    ok(`${v}: the asked engine booted`, !!jit2 === (engine === 'jit2') && words.every((w) => kernel.includes('kwemu.' + w)), `${jit2 || 'default'} | ${kernel}`);
    notes.push(`${v} = ${jit2 || 'default'} ${(/#[0-9a-f]{12}/.exec(kernel) || [''])[0]}`);
    await p.waitForTimeout(20000); // the page's own pre-install after the first quiet seconds
    let all = '';
    const step = async (cmd, ms) => { const r = await run(`${cmd} > /tmp/rs.txt 2>&1; cat /tmp/rs.txt`, ms); const o = r.out.split('\n').filter((l) => /^RAW/.test(l)).join('\n'); console.log(`-- ${v} ${cmd} (${r.s} s)\n${o || last(r.out, 6)}`); all += o + '\n'; return r; };
    await put(fs.readFileSync('tests/raw-set/raw.sh'), '/tmp/raw.sh');
    if (PART === 'cpu') {
      await put(fs.readFileSync(process.env.HOST_BIN || 'lrhost'), '/tmp/lrhost');
      const s = await step('sh /tmp/raw.sh setup /tmp', 1500000);
      ok(`${v}: Alpine root installed`, /RAWSETUP/.test(all) && !/RAWROM.*FAILED/.test(all), `${s.s} s ${(/RAWSETUP.*/.exec(all) || [''])[0]}`);
      notes.push(`${v} guest: ${(/RAWSETUP (.*)/.exec(all) || [])[1] || '?'}`);
      let wall = 0, sum0 = 0;
      for (let i = 0; i < REPS; i++) { const r = await step('sh /tmp/raw.sh run 1', 1500000); wall += r.s; if (!r.done) break; }
      const g = parse(all); cols[v] = g;
      for (const a of Object.values(g.t)) sum0 += a.reduce((x, y) => x + y, 0);
      ok(`${v}: the guest's clock agrees with the runner's`, sum0 > wall * 0.7 && sum0 < wall * 1.05, `programs ${sum0.toFixed(1)} s of ${wall.toFixed(1)} s`);
      ok(`${v}: same input as native`, g.corpus && g.corpus === nat.corpus, `${g.corpus} / ${nat.corpus}`);
      for (const k of Object.keys(nat.t)) ok(`${v}: ${k} output = native`, g.t[k]?.length === REPS && g.sum[k].size === 1 && nat.sum[k].size === 1 && [...g.sum[k]][0] === [...nat.sum[k]][0] && [...g.sum[k]][0].startsWith('0:'), `${[...(g.sum[k] || [])]} / ${[...nat.sum[k]]}; ${g.t[k]} s / ${nat.t[k]} s`);
    } else {
      await step(`sh /tmp/raw.sh vk ${REPS}`, 1500000);
      cols[v] = parse(all);
      ok(`${v}: vkmark ran on the page's WebGPU`, Object.keys(cols[v].vk).length === 5 && Object.keys(nat.vk).length === 5 && /kwvk/i.test(all), JSON.stringify(cols[v].vk));
    }
    const diff = Object.keys(nat.sha).filter((k) => nat.sha[k] !== cols[v].sha[k]);
    ok(`${v}: unmodified programs (sha256 = native)`, Object.keys(nat.sha).length && !diff.length, diff.join(' ') || `${Object.keys(nat.sha).length} files`);
    await ctx.close(); ctx = null;
  }
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
const f = (x) => x == null ? '-' : x < 10 ? x.toFixed(2) : x.toFixed(1), x = (a, b) => a && b ? (a / b).toFixed(1) + 'x' : '-';
console.log('\n=== SUMMARY ===');
console.log(`${TAG} RAW-SET ${PART}: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
for (const l of notes) console.log(l);
if (PART === 'cpu') {
  console.log(`seconds, median of ${REPS} (smaller is better); x = times slower than native on the same machine (smaller is better)`);
  console.log(`program | native arm64 | ${VARIANTS.join(' | ')} | ${VARIANTS.map((v) => v + ' / native').join(' | ')}`);
  for (const k of Object.keys(nat.t)) { const b = med(nat.t[k]); console.log(`${k} | ${f(b)} | ${VARIANTS.map((v) => f(med(cols[v]?.t[k] || []))).join(' | ')} | ${VARIANTS.map((v) => x(med(cols[v]?.t[k] || []), b)).join(' | ')}`); }
} else {
  console.log('vkmark, median (bigger is better); native = Ubuntu\'s vkmark on SwiftShader in a window, guest = Alpine\'s vkmark, no window, through WebGPU on the same SwiftShader');
  console.log(`scene (frames/s) | native | ${VARIANTS.join(' | ')}`);
  for (const k of ['vertex', 'texture', 'shading', 'cube', 'desktop']) console.log(`${k} | ${med(nat.vk[k] || []) ?? '-'} | ${VARIANTS.map((v) => med(cols[v]?.vk[k] || []) ?? '-').join(' | ')}`);
}
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
if (ctx) await ctx.close();
srv.close();
process.exit(pass ? 0 : 1);
