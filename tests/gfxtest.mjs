// Item ICD-VKWIN: the addresses of docs/DEVICE-CHECK.md "gfxtest" that need no saved disk, as the owner opens them on the iPhone, in Playwright's
// WebKit (BROWSER=webkit, with an iPhone's user agent and screen) or Chromium: the page, Start, `sh /run/gfxtest` typed in the terminal.
// Playwright's WebKit has no WebGPU: there the graphics part must say so in one line and the rest must still work.
//   - the first screen (terminal and page text) is printed, and must say that the saved Linux is not used
//   - "wasm tail calls": OFF with ?jittail=0, ON with ?jittail=2, counted in the engine's Worker
//   - without ?jittail (the window test) neither that line nor the processor part
//   - the processor part gives its 4 numbers, the last line says which parts worked, and nothing is left behind
// usage: BROWSER=webkit node tests/gfxtest.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit, devices } from 'playwright';

const WK = process.env.BROWSER === 'webkit', root = process.cwd(), PORT = 8157;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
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

// the addresses of docs/DEVICE-CHECK.md, read from there so the test and the document cannot differ
const PAGES = [...fs.readFileSync('docs/DEVICE-CHECK.md', 'utf8').matchAll(/InkShell\/(\?vk=1&data=0[^`\s]*)`/g)].map((m) => m[1]);
const checks = [], sums = []; let err = '', ctx = null;
const ok = (name, pass, i) => { checks.push(!!pass); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`); };
try {
  ok('three addresses in docs/DEVICE-CHECK.md', PAGES.length === 3, PAGES.join('  '));
  for (const q of PAGES) {
    const cpuPart = /jittail=/.test(q), want = /jittail=2/.test(q) ? 'ON' : 'OFF', name = cpuPart ? 'jittail ' + want : 'windows';
    const phone = WK ? (({ defaultBrowserType, ...d }) => d)(devices['iPhone 15 Pro']) : { viewport: { width: 1280, height: 900 } };
    ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'gt-')), { headless: process.env.HEADED !== '1', ...phone,
      ...(WK ? {} : { args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'] }) });
    const p = ctx.pages()[0] || await ctx.newPage();
    p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
    p.on('dialog', (d) => { console.log('DIALOG', d.message().slice(0, 300)); d.accept().catch(() => {}); });
    const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; const t = l.translateToString(true); s += (l.isWrapped ? '' : '\n') + t; } return s.trim(); });
    await p.goto(`http://localhost:${PORT}/index.html${q}`);
    await p.waitForTimeout(1500);
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 300000, polling: 500 });
    await p.waitForTimeout(12000); // the welcome lines and any late card
    const first = await screen(), text = await p.evaluate(() => { const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; }; return [...document.querySelectorAll('body *')].filter((e) => !e.closest('.xterm') && vis(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())).map((e) => e.innerText.trim()).filter(Boolean).join(' / '); });
    console.log(`--- first screen, ${q}\n${first}\n--- page text\n${text.slice(0, 3000)}\n---`);
    ok(`${name}: the first screen says the saved Linux is safe`, /Your saved Linux and its files are safe/.test(first.replace(/\n/g, ' ')), 'yes/no in the text above');
    await p.evaluate(() => send('sh /run/gfxtest\r'));
    const t0 = Date.now(); let out = '';
    while (Date.now() - t0 < 600000) { await p.waitForTimeout(2000); out = await screen(); if (/=== END ===|not found|can't open/.test(out)) break; }
    out = out.slice(Math.max(0, out.indexOf('gfxtest: 1 to 3')));
    console.log(`--- gfxtest, ${Math.round((Date.now() - t0) / 1000)} s\n${out}\n---`);
    const line = (re) => (re.exec(out) || [''])[0].replace(/\s+/g, ' ');
    const tail = line(/wasm tail calls:[^\n]*/), n = +((/(\d+) of the first/.exec(tail) || [])[1] || 0), of = +((/of the first (\d+)/.exec(tail) || [])[1] || 0);
    if (cpuPart) ok(`${name}: the engine's tail calls`, tail.startsWith('wasm tail calls: ' + want + ' ') && of >= 20 && (want === 'ON' ? n > of / 2 : n === 0) && /engine in the worker/.test(tail), tail);
    const cpu = [...out.matchAll(/^cpu (\w+): (\d+) ms/gm)]; if (cpuPart) ok(`${name}: processor part`, cpu.length === 4 && cpu.every((m) => +m[2] > 0), cpu.map((m) => m[1] + ' ' + m[2] + ' ms').join(', '));
    const gpu = await p.evaluate(async () => !!(navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null))), res = line(/RESULT [^\n]*/);
    const windows = /vkwin=4/.test(q) ? ['256', '1024', '2048', '4096'] : ['256'];
    const measured = (kib) => ['game', 'free'].every((l) => new RegExp(`^${l} +${kib} KiB: `, 'm').test(out));
    if (gpu) ok(`${name}: graphics part`, windows.every(measured) && res.startsWith('RESULT OK'), res);
    else ok(`${name}: no WebGPU is said in one line`, /^load: did not run: .*WebGPU/m.test(out) && res.startsWith(cpuPart ? 'RESULT PARTIAL: graphics did not run' : 'RESULT FAIL: graphics did not run') && (!cpuPart || /processor OK/.test(res)), line(/^load: did not run[^\n]*/m) + ' | ' + res);
    const left = await p.evaluate(async () => { const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', 'ls -d /run/gfxtest.d 2>/dev/null; pidof gfxload; grep " /data " /proc/mounts; true'], { user: 'root' }); return (r.stdout || '').trim(); });
    ok(`${name}: nothing left behind, no saved disk open`, !left, left || 'clean');
    sums.push(`${q}\n  ${tail}\n  ${cpu.map((m) => m[1] + ' ' + m[2] + ' ms').join(', ')}\n  ${res.replace('RESULT', 'result')}`);
    await ctx.close(); ctx = null;
  }
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
const pass = !err && checks.length === 1 + 5 * 2 + 3 && checks.every(Boolean);
console.log('\n=== SUMMARY ===');
console.log(`[CI-${WK ? 'WebKit' : 'Chromium'}] gfxtest: ${pass ? 'OK' : 'FAIL'} (${checks.filter(Boolean).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
for (const s of sums) console.log(s);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
if (ctx) await ctx.close().catch(() => {});
srv.close();
process.stdout.write('', () => process.exit(pass ? 0 : 1));
