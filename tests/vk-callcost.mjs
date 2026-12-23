// Item ICD-CALLCOST (manager 22/12): ns per recorded Vulkan call in the page's Linux (loader + guest ICD), per call kind,
// against an empty loader-dispatched call and a bare record append (tests/vk-callcost/cc.c). VARIANTS: default (ICD as
// shipped), hot0 (KWVK_HOT=0), or any @QUERY for the page (e.g. ldarc0@kwemu=ldarc=0).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8157;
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

const VARIANTS = (process.env.VARIANTS || 'default,hot0').split(',');
const checks = [], res = {}; let err = '';
const ok = (name, pass, i) => { checks.push({ name, pass: !!pass }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`); };
const last = (o, k = 3) => o.trim().split('\n').filter(Boolean).slice(-k).join(' | ').slice(0, 800);
const b64 = fs.readFileSync(process.env.CC_B64 || 'cc.b64', 'utf8').trim();
let ctx = null;
try {
  for (const v of VARIANTS) {
    ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-')), { headless: process.env.HEADED !== '1', viewport: { width: 1280, height: 900 }, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'] });
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
    p.on('dialog', (d) => d.accept().catch(() => {}));
    const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; const t = l.translateToString(true); s += (l.isWrapped ? '' : '\n') + t; } return s; });
    let n = 0;
    const run = async (cmd, ms) => {
      const k = ++n, t0 = Date.now();
      await p.evaluate(() => term.clear());
      await p.evaluate((t) => send(t), `clear; ${cmd}; echo CC${k}-$((1+1))E\r`);
      let out = '';
      for (;;) { out = await screen(); if (out.includes(`CC${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
      return { out: out.slice(0, Math.max(0, out.indexOf(`CC${k}-2E`)) || undefined), s: Math.round((Date.now() - t0) / 100) / 10 };
    };
    const extra = v.includes('@') ? '&' + v.slice(v.indexOf('@') + 1) : '';
    await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&vk=1&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}${extra}`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
    await p.waitForTimeout(3000);
    for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
    const add = await run('for i in 1 2 3 4 5; do apk add -q vulkan-loader > /tmp/apk.txt 2>&1 && break; tail -2 /tmp/apk.txt; sleep 5; done; ls /usr/lib/libvulkan.so.1 && echo RC=0', 900000);
    ok(`${v}: apk add vulkan-loader`, /RC=0/.test(add.out), `${add.s} s ${last(add.out, 1)}`);
    await run('rm -f /tmp/cc.b64', 20000);
    for (let i = 0; i < b64.length; i += 600) await run(`echo ${b64.slice(i, i + 600)} >> /tmp/cc.b64`, 20000);
    const put = await run('base64 -d /tmp/cc.b64 | gunzip > /tmp/cc && chmod +x /tmp/cc && echo RC=0', 30000);
    ok(`${v}: bench in the guest`, /RC=0/.test(put.out), last(put.out, 1));
    for (let i = 0; i < 60 && !(await run('test -e /usr/lib/kw/libvulkan_kw.so && echo ICD=ok', 20000)).out.includes('ICD=ok'); i++) await p.waitForTimeout(2000);
    const env = v.startsWith('hot0') ? 'KWVK_HOT=0 ' : '';
    const g = await run(`${env}/tmp/cc > /tmp/cc.txt 2>&1; echo RC=$?; cat /tmp/cc.txt`, 1800000);
    res[v] = {};
    for (const m of g.out.matchAll(/^CC (.+?) ([\d.]+)$/gm)) res[v][m[1]] = +m[2];
    ok(`${v}: bench ran`, /CCDONE/.test(g.out), `${g.s} s ${last(g.out, 12).replace(/\n/g, ' | ')}`);
    await ctx.close(); ctx = null;
  }
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
if (ctx) await ctx.close().catch(() => {});
srv.close();
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
const names = [...new Set(Object.values(res).flatMap((r) => Object.keys(r)))];
console.log(`| call (ns per call, smaller is better) | ${VARIANTS.join(' | ')} |`);
console.log(`| --- | ${VARIANTS.map(() => '---').join(' | ')} |`);
for (const k of names) console.log(`| ${k} | ${VARIANTS.map((v) => res[v]?.[k] ?? '-').join(' | ')} |`);
console.log(`[CI-Chromium SwiftShader] ICD-CALLCOST: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
process.stdout.write('', () => process.exit(pass ? 0 : 1));
