// item VK-ON (EXE-WEB proof 1): with ?vk=1 the guest gets the engine's Vulkan (ICD libvulkan_kw.so -> vsock -> a WebGPU renderer
// on the page, SPIR-V -> WGSL by vendor/unkernel/kwvk-naga.wasm). Checks: vulkaninfo names the kwvk device, a Vulkan program
// draws (vkcube headless frames, if this vkcube has a headless mode), and with ?vk=0 the ICD stays off.
// VK-DEFAULT: VK=default opens the page without ?vk: Vulkan is on, and nothing of it is fetched or written, and no line of it is in the
// terminal, before the first Vulkan program; after it the write-tracking ICD is installed. VK=nogpu: the same page in a Chromium without
// WebGPU starts as always, with no Vulkan line in the terminal.
// CI Chromium (WebGPU on SwiftShader). usage: BROWSER=chromium VK=1|0|default|nogpu node tests/vk-on.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]', MODE = process.env.VK || '1';
const VK = MODE === '1' || MODE === 'default', DEF = MODE === 'default' || MODE === 'nogpu';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8141;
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
const checks = []; let err = '';
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
const args = WK ? [] : MODE === 'nogpu' ? ['--disable-features=WebGPU,Vulkan', '--disable-gpu'] : ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'];
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'vk-')), { headless: process.env.HEADED !== '1', viewport: { width: 1200, height: 900 }, args, ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}) });
const p = ctx.pages()[0] || await ctx.newPage();
const vkLog = [], vkGets = []; // VK-DEFAULT: the Vulkan parts the page fetched
p.on('request', (q) => { if (/kwvk-naga\.wasm|libvulkan_kw\.so|_chunks\/vk-(host|shader)\.mjs/.test(q.url())) vkGets.push(q.url().replace(/^.*\//, '').replace(/\?.*/, '')); });
p.on('console', (m) => { const t = m.text(); if (/\bvk\b/.test(t)) { vkLog.push(t); console.log('LOG', t.slice(0, 240)); } });
p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms) { // the end marker is built by the shell, so the typed line never matches it
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo VK${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`VK${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  return { out: out.slice(0, Math.max(0, out.indexOf(`VK${k}-2E`)) || undefined), s: Math.round((Date.now() - t0) / 100) / 10, done: out.includes(`VK${k}-2E`) };
}
let info = {};
try {
  const net = `&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`;
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel${DEF ? '' : '&vk=' + MODE}${net}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000); // the shell answers
  const gpu = await p.evaluate(async () => { try { const a = await navigator.gpu?.requestAdapter(); return a ? 'yes' : 'no adapter'; } catch (e) { return 'error ' + e.message; } });
  info.pageWebGPU = gpu;
  if (DEF) {
    await p.waitForTimeout(8000); // the explicit ?vk=1 fetches its parts 6 s after the start
    const before = await p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
    const vkLines = before.split('\n').filter((l) => /\[(host|vk)\]|kwvk|WebGPU/.test(l));
    ok('on by default: Vulkan is on (no ?vk)', await p.evaluate(() => window.__uk.vk === true), `__uk.vk, page WebGPU: ${gpu}`);
    ok('on by default: nothing of Vulkan fetched before the first Vulkan program', vkGets.length === 0, vkGets.join(', ') || 'none');
    ok('on by default: no Vulkan line in the terminal', vkLines.length === 0, vkLines.join(' | ').slice(0, 200) || 'none');
  }
  const add = await run('for i in $(seq 30); do apk add -q vulkan-loader vulkan-tools 2>&1 | tail -2; command -v vulkaninfo >/dev/null && break; sleep 3; done; command -v vulkaninfo >/dev/null; echo RC=$?', 600000);
  ok('apk add vulkan-loader vulkan-tools', add.done && /RC=0/.test(add.out), `${add.s} s ${add.out.trim().slice(-120)}`);
  const vi = await run('vulkaninfo --summary 2>&1 | grep -E "deviceName|driverName|apiVersion|deviceType|ERROR|Skipping" | head -12', 300000);
  console.log(vi.out);
  const kw = /deviceName\s*=\s*.*kwvk/i.test(vi.out) || /driverName\s*=\s*.*kw/i.test(vi.out);
  info.vulkaninfo = vi.out.trim().split('\n').filter((l) => /deviceName|driverName|apiVersion/.test(l)).map((l) => l.trim()).join(' | ').slice(0, 300);
  if (MODE === 'nogpu') ok('without WebGPU the shell works and no kwvk device is offered', vi.done && !kw, `${vi.s} s`);
  else if (VK) ok('vulkaninfo names the engine\'s WebGPU device (kwvk)', kw, `${vi.s} s: ${info.vulkaninfo || vi.out.trim().slice(-200)}`);
  else ok('with ?vk=0 the kwvk device is not offered', !kw, `${vi.s} s`);
  if (MODE === 'default') {
    await p.waitForFunction(() => !!window.__uk.vkIcd, null, { timeout: 60000 }).catch(() => {});
    const icd = await p.evaluate(() => window.__uk.vkIcd || '');
    ok('on by default: the write-tracking ICD is installed after the first Vulkan program', /rc=0/.test(icd), icd.replace(/\s+/g, ' ').slice(-80) || 'not installed');
    info.vkFetched = vkGets.join(', ');
  }
  if (VK && MODE !== 'default') {
    ok('the page loaded the Vulkan renderer', vkLog.some((l) => /renderer ready/.test(l)), vkLog.filter((l) => /ready|no renderer|failed/.test(l)).join(' | ').slice(0, 240) || 'no log line');
    // proof 2 preview: vkcube can render without a window on some builds (--wsi headless); only reported, not a pass/fail yet
    const cube = await run('timeout 60 vkcube --help 2>&1 | grep -iA3 wsi | head -4; timeout 60 vkcube --wsi headless --c 60 2>&1 | tail -3; echo RC=$?', 120000);
    info.vkcubeHeadless = (cube.out.trim().split('\n').slice(-3).join(' | ') || '').slice(0, 200) + ` (${cube.s} s)`;
    console.log('vkcube headless:', info.vkcubeHeadless);
    // proof 3 preview: vkmark without a window (info only): its score line
    const vm = await run('apk add -q vkmark >/dev/null 2>&1; command -v vkmark; vkmark --help 2>&1 | grep -i -A2 winsys | head -6; timeout 240 vkmark --winsys headless -b clear:duration=3 -b cube:duration=5 2>&1 | tail -6; echo RC=$?', 400000);
    info.vkmark = vm.out.trim().split('\n').slice(-6).join(' | ').slice(0, 300) + ` (${vm.s} s)`;
    console.log('vkmark:', info.vkmark);
  }
  await run('apk del -q vulkan-loader vulkan-tools vkmark; echo RC=$?', 120000); // leave the disk as it was
} catch (e) { err = String(e && e.message || e); console.log('ERROR', err); }
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
console.log(`${TAG} VK-ON vk=${MODE}: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
for (const [k, v] of Object.entries(info)) console.log(`${k}: ${v}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
await ctx.close(); srv.close();
process.exit(pass ? 0 : 1);
