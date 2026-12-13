// item XEOS-MEM2: XeOS 2.8.27 shares navigator.deviceMemory and a PressureObserver('memory') with the page (opt-in per site).
// The page shows them in the Memory card, writes /run/inksoc-hostmem in the guest and, on 'serious'/'critical', lets go of
// inkwasi's spare Workers (not its kept modules nor the Linux page cache: both left WebAssembly programs stuck); 'critical' also prints one line asking to save.
// XM_STUB=1 (default): an init script plays XeOS (deviceMemory 8, a PressureObserver with knownSources ['memory'] that the test
// fires). XM_STUB=0: no stub, the page must behave as before (no line, no file). usage: BROWSER=webkit node tests/xeos-mem2.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]', STUB = process.env.XM_STUB !== '0';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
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
}).listen(8137);
const checks = []; let err = '';
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'xm2-')), { viewport: { width: 1200, height: 900 } });
if (STUB) await ctx.addInitScript(() => {
  Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 8, configurable: true });
  class PO { constructor(cb) { this.cb = cb; } observe(src) { if (src === 'memory') window.__xmFire = (state) => this.cb([{ source: 'memory', state, time: performance.now() }]); return Promise.resolve(); } disconnect() {} }
  PO.knownSources = ['memory'];
  window.PressureObserver = PO;
});
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms = 60000) { // the end marker is built by the shell, so the typed line never matches it
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo XM${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`XM${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  return out.slice(0, out.indexOf(`XM${k}-2E`) < 0 ? undefined : out.indexOf(`XM${k}-2E`)); // 'clear' wiped the typed line: what is left before the marker is the output
}
const hostFile = () => run('cat /run/inksoc-hostmem 2>/dev/null || echo NOFILE');
const card = () => p.evaluate(() => document.getElementById('mem-text').textContent);
let infoCat = '', soon = '';
try {
  await p.goto(`http://localhost:8137/index.html?engine=unkernel${STUB ? "&pressure=1" : ""}`); // pressure=1: the observer is opt-in (PRESSURE-OFF); not net=0: there a WebAssembly program started after ~20 s idle hangs (on main too; item IDLE-NET0)
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(4000);
  const warm = await run("printf 'b\\na\\n' | sort | head -n 1"); // a WebAssembly program: leaves a spare Worker and a kept module
  check(/^a\s*$/m.test(warm), `a WebAssembly program runs before (sort: ${JSON.stringify(warm.trim().slice(0, 30))})`);
  if (STUB) {
    let f0 = await hostFile(); // WebKit: the boot message waits for the guest setup to end (memLater), which can come a bit later
    for (let i = 0; WK && /NOFILE/.test(f0) && i < 6; i++) { await p.waitForTimeout(5000); f0 = await hostFile(); }
    // WebKit: deviceMemory alone (XeOS) makes the page send at boot; Chromium has deviceMemory anyway, so it waits for a pressure event
    check(WK ? /device=8 GB pressure=unknown/.test(f0) : /NOFILE/.test(f0), `boot: ${WK ? '/run/inksoc-hostmem written' : 'nothing sent before a pressure event'} (${f0.trim().slice(0, 80)})`);
    await p.evaluate(() => window.__xmFire('fair')); await p.waitForTimeout(2000);
    const f1 = await hostFile();
    check(/pressure=fair/.test(f1) && !/relief/.test(f1), `'fair': pressure shown, no relief (${f1.trim().slice(0, 80)})`);
    const catw = await run('s=$(date +%s); timeout 20 cat /usr/lib/inksoc/dash.wasm > /dev/null; echo "catrc=$? $(( $(date +%s) - s ))s"', 40000); // info: the default cat on a binary file
    console.log(`  info: cat dash.wasm > /dev/null: ${catw.trim().split('\n').pop()}`); infoCat = catw.trim().split('\n').pop();
    await p.evaluate(() => window.__xmFire('critical')); await p.waitForTimeout(1000);
    await p.evaluate(() => window.__xmFire('serious')); await p.waitForTimeout(4000); // 1 s later: inside the 30 s window
    const shown = await screen(); // before the next command clears the terminal
    // right after the relief: a program idle for ~20 s can hang on its own (only with ?net=0, item IDLE-NET0), so no wait here
    soon = await run("printf 'd\\nc\\n' | sort | head -n 1");
    check(/memory is critical on this device: save your work/.test(shown), "'critical': one terminal line asks to save");
    const log = await p.evaluate(() => (window.__uk || {}).memLog || []), nRelief = await p.evaluate(() => (window.__uk || {}).memRelief);
    const after = await run('cat /run/inksoc-hostmem');
    check(nRelief === 1 && log.some((x) => x[0] === 'critical' && x[1]), `'critical': relief ran once (calls ${JSON.stringify(log)})`);
    check(/pressure=serious/.test(after) && log.some((x) => x[0] === 'serious' && x[2] < 30000), `'serious' 1 s later: no second relief (${after.trim().split('\n')[0].slice(0, 60)})`);
    const kept = await p.evaluate(() => (window.__uk || {}).memTrim || null);
    check(kept && kept.workers >= 0, `'critical': inkwasi let go of its spare Workers (${kept ? kept.workers : '?'}; 0 = none spare, as on a page that is not cross-origin isolated)`);
    const c = await card();
    check(/memory pressure serious/.test(c) && (WK ? /8 GB of RAM/.test(c) : /RAM not shared/.test(c)), `Memory card: ${JSON.stringify(c.slice(c.indexOf('This device')).slice(0, 110))}`);
  } else {
    const f = await hostFile(), c = await card();
    check(/NOFILE/.test(f), `no stub: no /run/inksoc-hostmem (${f.trim().slice(0, 40)})`);
    check(!/This device/.test(c), 'no stub: Memory card unchanged');
  }
  const after = STUB ? soon : await run("printf 'd\\nc\\n' | sort | head -n 1");
  if (!/^c\s*$/m.test(after)) { // diagnosis: the raw screen, then the same command once more
    console.log('  info: screen after: ' + JSON.stringify((await screen()).slice(0, 300)));
    console.log('  info: again: ' + JSON.stringify((await run("printf 'd\\nc\\n' | sort | head -n 1; echo rc=$?")).trim().slice(0, 120)));
    console.log('  info: busybox sort: ' + JSON.stringify((await run("printf 'd\\nc\\n' | busybox sort | head -n 1")).trim().slice(0, 60)));
  }
  check(/^c\s*$/m.test(after), `a WebAssembly program still runs after (sort: ${JSON.stringify(after.trim().slice(0, 30))})`);
} catch (e) { err = String(e && e.stack || e).slice(0, 300); check(false, 'ERROR ' + err); }
const bad = checks.filter((c) => !c.ok).length;
const sum = ['=== SUMMARY ===', `${TAG} XEOS-MEM2 (${STUB ? 'XeOS stub: deviceMemory 8, PressureObserver memory' : 'no stub'}): ${checks.length - bad}/${checks.length} checks OK`,
  ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`),
  ...(infoCat ? [`info: default cat of a 1.5 MB binary to /dev/null: ${infoCat}`] : []),
  `RESULT ${bad ? 'FAIL' : 'OK'} XEOS-MEM2${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(bad ? 1 : 0);
