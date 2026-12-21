// item DISP-WL (EXE-WEB proof 2): ?wl=1 (+ ?vk=1) shows the guest's Wayland apps as windows over the terminal (wl.js,
// vendor/wland). Checks: the relay is written and started, `wland vkcube` opens a window, frames reach it (commits,
// Vulkan external images), a screenshot of it. Based on tests/vk-on.mjs.
// (VK-ON header follows)
// item VK-ON (EXE-WEB proof 1): with ?vk=1 the guest gets the engine's Vulkan (ICD libvulkan_kw.so -> vsock -> a WebGPU renderer
// on the page, SPIR-V -> WGSL by vendor/unkernel/kwvk-naga.wasm). Checks: vulkaninfo names the kwvk device, a Vulkan program
// draws (vkcube headless frames, if this vkcube has a headless mode), and without ?vk=1 the ICD stays off as before.
// CI Chromium (WebGPU on SwiftShader). usage: BROWSER=chromium VK=1 node tests/vk-on.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]', VK = process.env.VK !== '0';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8142;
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
const args = WK ? [] : ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist'];
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'wl-')), { headless: process.env.HEADED !== '1', viewport: { width: 1200, height: 900 }, args, ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}) });
const p = ctx.pages()[0] || await ctx.newPage();
const vkLog = [];
p.on('console', (m) => { const t = m.text(); if (/\bvk\b|wayland/.test(t)) { vkLog.push(t); console.log('LOG', t.slice(0, 240)); } });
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
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&wl=1${VK ? '&vk=1' : ''}${process.env.WLEXT === '0' ? '&wlext=0' : ''}${net}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  // WL-NOGPU: Playwright's Linux WebKit has no navigator.gpu; the page must say so clearly, then the rest is skipped
  if (!(await p.evaluate(() => !!navigator.gpu))) {
    const said = vkLog.find((t) => /no WebGPU|no navigator\.gpu/.test(t));
    ok('the page reports the missing WebGPU', said, said ? said.slice(0, 160) : `no such log line (${vkLog.length} vk lines)`);
    info.skip = 'SKIP: no WebGPU in this browser build';
    console.log(info.skip);
    throw 'skip';
  }
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
  // WL-RACE: the page only installs the relay (no boot relay to race the first `wland APP`)
  const rel = await run('for i in $(seq 20); do test -x /usr/lib/kw/wlandr && break; sleep 1; done; test -x /usr/lib/kw/wlandr && echo RELAY=up; /usr/lib/kw/wlandr --version | grep -o external-buffers', 60000);
  ok('the relay is installed', /RELAY=up/.test(rel.out) && /external-buffers/.test(rel.out), rel.out.trim().split('\n').slice(-2).join(' | ').slice(0, 200));
  const add = await run('for i in $(seq 30); do apk add -q vulkan-loader vulkan-tools 2>&1 | tail -2; command -v vkcube >/dev/null && break; sleep 3; done; command -v vkcube >/dev/null; echo RC=$?', 600000);
  ok('apk add vulkan-loader vulkan-tools', add.done && /RC=0/.test(add.out), `${add.s} s`);
  // WL-OFFLINE (owner 20/12: the proof video is in airplane mode): the network goes away before the first window; wland's
  // files must already be in the service worker's cache (wl.js fetches them a few seconds after boot)
  await p.waitForTimeout(4000);
  await ctx.setOffline(true);
  // WL-RETRY (owner's iPhone 20/12: after one failed start every later app was refused): the first start fails, the next app works
  await p.evaluate(() => { self.__inkWlFailOnce = true; });
  const f1 = await run('timeout 40 wland vkcube > /tmp/vk1.log 2>&1; echo RC=$?; tail -2 /tmp/vk1.log', 60000);
  const st1 = await p.evaluate(() => ({ ...self.__inkWl.stats }));
  ok('a failed wland start is reported and does not close the port', st1.fails === 1, `fails ${st1.fails}, state ${st1.state}, ${f1.out.trim().split('\n').slice(-2).join(' | ').slice(0, 160)}`);
  await p.evaluate((t) => send(t), 'wland vkcube > /tmp/vkcube.log 2>&1 &\r');
  let st = null;
  for (let i = 0; i < 90; i++) { st = await p.evaluate(() => self.__inkWl && { ...self.__inkWl.stats, list: self.__inkWl.windows() }); if (st && st.windows > 0 && st.commits > 20) break; await p.waitForTimeout(1000); }
  info.wl = JSON.stringify(st);
  ok('vkcube opens a window over the terminal (offline)', st && st.windows > 0, info.wl);
  ok('frames reach the window', st && st.commits > 20, `commits ${st && st.commits}, Vulkan external images ${st && st.extImages}`);
  const shot = path.join(process.env.SHOT_DIR || os.tmpdir(), `disp-wl-${WK ? 'webkit' : 'chromium'}.png`);
  await p.screenshot({ path: shot }); info.screenshot = shot;
  const log = await run('pkill vkcube; sleep 1; tail -5 /tmp/vkcube.log', 30000);
  info.vkcubeLog = log.out.trim().split('\n').slice(-3).join(' | ').slice(0, 240);
  // WL-KEYS (owner 20/12, iPad: the cube could not be closed, ^C and esc did nothing, the terminal's cursor stayed hollow)
  const fgCube = async () => {
    await p.evaluate(() => term.clear());
    await p.evaluate((t) => send(t), 'wland vkcube\r');
    for (let i = 0; i < 60; i++) { const s = await p.evaluate(() => self.__inkWl.stats.windows); if (s > 0) break; await p.waitForTimeout(1000); }
    await p.waitForTimeout(3000);
  };
  const shellBack = async (tag) => {
    await p.keyboard.type(`echo ${tag}$((2+3))`); await p.keyboard.press('Enter');
    let back = false;
    for (let i = 0; i < 30 && !back; i++) { back = new RegExp(tag + '5').test(await screen()); if (!back) await p.waitForTimeout(1000); }
    return back;
  };
  // 1) ✕ Close closes the window: vkcube quits, the layer goes, the keys reach the shell again
  await fgCube();
  await p.locator('.wl-btn.wl-x.on').click();
  for (let i = 0; i < 20; i++) { if (!(await p.evaluate(() => self.__inkWl.stats.windows))) break; await p.waitForTimeout(500); }
  const closed = await p.evaluate(() => ({ windows: self.__inkWl.stats.windows, active: document.activeElement && (document.activeElement.className || document.activeElement.tagName) }));
  const back1 = await shellBack('CLOSED');
  ok('✕ Close quits vkcube and the keyboard types in the terminal again', closed.windows === 0 && back1, `windows ${closed.windows}, typed ${back1}, focus ${closed.active}`);
  // 2) Terminal hides the windows and gives the keys to the terminal; ^C of the key bar stops the app
  await fgCube();
  await p.locator('.wl-btn.on', { hasText: 'Terminal' }).click();
  const focusT = await p.evaluate(() => document.activeElement && document.activeElement.className);
  ok('Terminal button gives the focus to the terminal', /xterm-helper-textarea/.test(focusT || ''), `focus ${focusT}`);
  const vis = await p.evaluate(() => getComputedStyle(document.getElementById('wl-layer')).display);
  await p.locator('#keys button[data-k="^C"]').click();
  await p.waitForTimeout(3000);
  const typed = await shellBack('TYPED');
  const fg = await p.evaluate(() => ({ windows: self.__inkWl.stats.windows, active: document.activeElement && (document.activeElement.className || document.activeElement.tagName) }));
  ok('Terminal button then ^C stops vkcube and the keyboard types in the terminal', vis === 'none' && typed && fg.windows === 0, `layer ${vis}, typed ${typed}, windows ${fg.windows}, focus ${fg.active}`);
  // WL-KEEP (owner's iPhone 20/12): after a reload the relay is on the disk, the kw rc starts it at boot, and the page must
  // not rewrite it under the running relay (wland then took it for dead: "socket in use"); the next `wland vkcube` works
  await ctx.setOffline(false);
  await p.reload();
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out.includes('READY42'); i++) await p.waitForTimeout(2000);
  await p.waitForTimeout(12000);
  const boot2 = await run('ps -o pid,args | grep -c "[w]landr --link"', 20000);
  await p.evaluate((t) => send(t), 'wland vkcube > /tmp/vkcube2.log 2>&1 &\r');
  let st2 = null;
  for (let i = 0; i < 60; i++) { st2 = await p.evaluate(() => self.__inkWl && { ...self.__inkWl.stats }); if (st2 && st2.windows > 0) break; await p.waitForTimeout(1000); }
  const log2 = await run('pkill vkcube; sleep 1; tail -2 /tmp/vkcube2.log; ps -o pid,args | grep -c "[w]landr --link"', 30000);
  ok('after a reload (relay on the disk, started at boot) wland vkcube opens a window', st2 && st2.windows > 0, `relays at boot ${boot2.out.trim().split('\n').pop()}, windows ${st2 && st2.windows}, ${log2.out.trim().split('\n').slice(-3).join(' | ').slice(0, 200)}`);
  await run('apk del -q vulkan-loader vulkan-tools; echo RC=$?', 120000);
} catch (e) { if (e !== 'skip') { err = String(e && e.message || e); console.log('ERROR', err); } }
const pass = !err && checks.length > 0 && checks.every((c) => c.pass);
console.log('\n=== SUMMARY ===');
console.log(`${TAG} DISP-WL vk=${VK ? 1 : 0}: ${pass ? 'OK' : 'FAIL'} (${checks.filter((c) => c.pass).length}/${checks.length} checks${err ? ', error: ' + err : ''})`);
for (const [k, v] of Object.entries(info)) console.log(`${k}: ${v}`);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
await ctx.close(); srv.close();
process.exit(pass ? 0 : 1);
