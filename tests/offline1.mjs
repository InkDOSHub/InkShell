// Item OFFLINE1: sw.js keeps the kernel, the Alpine image, overlay.tar and the scripts in this browser's cache.
// One persistent WebKit profile: 1. first start (network); 2. second start: the kernel and the image are not fetched
// again and "Downloaded the kernel" is faster; 3. the server is stopped (no network at all): the page still opens and
// Linux starts. Neither the second start nor
// the one after Settings > Update may fetch a script. A catalog module (?sha=) is asked for with no-store, so that only sw.js
// keeps it (item MODULES-ONCE), and runs with the server stopped. Summary: download/boot times of each start and the requests the server saw.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8181;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = []; let ok = true;
const note = (m) => out.push(`     ${m}`);
const check = (c, m) => { out.push(`${c ? 'OK  ' : 'FAIL'} ${m}`); if (!c) ok = false; };
function web() {
  try {
    let best = 0, pid = 0;
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[3])) continue;
      if ((WK ? /WebProcess/ : /--type=renderer/).test(m[3]) && +m[2] > best) { best = +m[2]; pid = +m[1]; }
    }
    if (!pid) return null;
    let pss = 0; for (const ln of fs.readFileSync('/proc/' + pid + '/smaps_rollup', 'utf8').split('\n')) { const p = /^Pss:\s+(\d+)/.exec(ln); if (p) pss += +p[1]; }
    return Math.round(pss / 1024);
  } catch (e) { return null; }
}
const hits = new Map(); // requests per file name, to see what the second start still fetches
// scripts, styles and overlay.tar that a start fetched (sw.js: the browser always asks; what Settings > Update itself fetches is not counted)
let versioned = new Set();
// WebKit asks the network, not the service worker, for what a program's Worker imports (wasi.js; inkwasi-worker.js from inkwasi-start.js,
// app 534). As on main; not counted here (the offline start, case 3, still runs a program)
const byWorker = (from) => WK && /^((ink)?wasi-worker|inkwasi-start)\.js$/.test(from);
const counted = (u, req) => /(?<!\/sw)\.(m?js|css|tar)$/.test(u.pathname) && u.searchParams.has('v') && !req.headers['x-ink-update'];
const modules = []; // requests for catalog modules: [url, its cache-control header]
const srv = http.createServer((req, res) => {
  if (/[?&]sha=/.test(req.url)) modules.push([req.url, req.headers['cache-control'] || 'no header']);
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  const from = path.basename(String(req.headers.referer || '').replace(/\?.*/, ''));
  if (counted(u, req) && fs.existsSync(p) && !byWorker(from)) versioned.add(`${u.pathname.slice(1)} (for ${from || 'the page'})`);
  const n = path.basename(u.pathname); hits.set(n, (hits.get(n) || 0) + 1);
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) { // the SDK reads the distro disk in ranges
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
const socks = new Set(); srv.on('connection', (s) => { socks.add(s); s.on('close', () => socks.delete(s)); });

let ctx = null, p = null, k = 0; const DM = [], T0 = Date.now();
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(300); } };
const step = async (cmd, ms = 120000) => {
  const id = 'm' + (++k);
  await p.evaluate(() => term.clear()); await p.waitForTimeout(300);
  await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`);
  const s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms) || '';
  return (key) => { const m = [...s.matchAll(new RegExp(key + '=(\\S+)', 'g'))]; return m.length ? m[m.length - 1][1] : undefined; };
};
const boot = async (q) => {
  const t0 = Date.now();
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0${q}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  const s = await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000);
  if (!s) throw new Error('no prompt (' + q + ')');
  await p.waitForTimeout(4000);
  // BOOT-BANNER: the download line is rewritten on screen, so the time comes from window.__uk.kernelMs
  const km = await p.evaluate(() => (window.__uk && window.__uk.kernelMs) || null);
  return { ms: Date.now() - t0, screen: (await text()) + (km != null ? '\nDownloaded the kernel (' + km + ' ms)' : '') };
};
const dlms = (s) => { const m = /Downloaded the kernel[^(]*\((\d+) ms\)/.exec(s || ''); return m ? +m[1] : null; };
const big = () => ['unkernel.wasm', 'alpine.erofs.gz', 'overlay.tar'].map((n) => n + ' ' + (hits.get(n) || 0)).join(', ');
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'off-')), { viewport: { width: 1200, height: 800 } });
  p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => DM.push('pageerror ' + String(e.message).slice(0, 100)));
  // 1. first start: everything from the network; the service worker takes the page over and keeps the files
  let b = await boot('');
  const d1 = dlms(b.screen);
  await p.waitForTimeout(6000); // the whole Alpine image is kept in the background (the SDK reads it in ranges)
  note(`1. first start: kernel download ${d1} ms, boot ${b.ms} ms; server: ${big()}`);
  const keys = await p.evaluate(async () => { try { const c = await caches.open('inkshell-files-1'); return (await c.keys()).map((r) => new URL(r.url).pathname.split('/').pop()).join(' '); } catch (e) { return 'none: ' + e.message; } });
  check(/unkernel\.wasm/.test(keys) && /alpine\.erofs/.test(keys) && /overlay\.tar/.test(keys), `1. cache has the kernel, the Alpine image and overlay.tar (${keys.split(' ').length} files)`);
  // 2. second start: from the cache
  hits.clear(); await p.goto('about:blank'); await p.waitForTimeout(2000); versioned = new Set();
  b = await boot('');
  const d2 = dlms(b.screen);
  check(!hits.get('unkernel.wasm') && !hits.get('alpine.erofs.gz') && !hits.get('overlay.tar'), `2. second start fetched none of the big files again (server: ${big()})`);
  check(!versioned.size, `2. second start fetched ${versioned.size} scripts again: ${[...versioned].join(' ') || 'none'}`);
  // from this browser's cache through the service worker: ~1 s for 12.8 MB in CI WebKit; the first start here reads a
  // localhost server (~0.2 s), so it is not the reference: a real network was 3-5 s on the owner's iPhone
  check(d2 != null && d2 < 2500, `2. kernel from the cache ${d2} ms (first start, localhost server: ${d1} ms; iPhone network: 3000-5000 ms), boot ${b.ms} ms`);
  // 2b. item RESTART-RELOAD: Settings > Apply (restart) after a booted kernel reloads the page and Linux starts again
  {
    let navs = 0; const onNav = (f) => { if (f === p.mainFrame()) navs++; }; p.on('framenavigated', onNav);
    const t0 = Date.now();
    await p.evaluate(() => term.clear());
    await p.evaluate(() => { $('apply').hidden = false; $('apply').click(); });
    await p.waitForTimeout(3000); // the reload: page scripts gone for a moment
    let s2 = null;
    for (const end = Date.now() + 240000; !s2 && Date.now() < end;) {
      s2 = await text().then((x) => /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(x) ? x : null, () => null);
      if (!s2) await p.waitForTimeout(1000);
    }
    p.off('framenavigated', onNav);
    check(!!s2 && navs >= 1, `2b. restart (Settings > Apply) reloaded the page (${navs} navigation) and Linux started again (${Date.now() - t0} ms)`);
    await p.waitForTimeout(3000);
  }
  // 2c. Settings > Update brings every file of the new version, the engine's too: the start after it fetches none by itself
  {
    const gone = await p.evaluate(async () => {
      const c = await caches.open('inkshell-files-1');
      let n = 0;
      for (const k of await c.keys()) if (/\.(m?js|css|tar)\?v=/.test(k.url)) n += await c.delete(k);
      await c.put('app.js?v=587', new Response('an older version'));
      return n;
    });
    versioned = new Set();
    const reload = p.waitForEvent('framenavigated', { timeout: 60000 });
    await p.evaluate(() => { term.clear(); $('upd-btn').click(); });
    await reload;
    let s2 = null;
    for (const end = Date.now() + 240000; !s2 && Date.now() < end;) {
      s2 = await text().then((x) => /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(x) ? x : null, () => null);
      if (!s2) await p.waitForTimeout(1000);
    }
    const said = await p.evaluate(() => sessionStorage.getItem('upd-last'));
    const after = `${versioned.size} of them itself: ${[...versioned].join(' ') || 'none'}`;
    check(gone > 5 && !!s2 && !versioned.size, `2c. ${gone} files deleted, Update (${said}), then the start fetched ${after}`);
    const twice = await p.evaluate(async () => {
      const c = await caches.open('inkshell-files-1');
      const all = (await c.keys()).filter((k) => /\?v=/.test(k.url)).map((k) => k.url.replace(location.origin, ''));
      const names = all.map((x) => x.replace(/\?.*/, ''));
      return all.filter((x, i) => names.indexOf(names[i]) !== names.lastIndexOf(names[i])).join(' ');
    });
    check(!twice, `2c. one version of each file is kept: ${twice || 'yes'}`);
    await p.waitForTimeout(3000);
  }
  // 2d. item MODULES-ONCE: sw.js asks for a module with no-store (the browser then says no-cache), so the HTTP cache keeps no copy
  const cached = () => p.evaluate(async () => {
    const c = await caches.open('inkshell-files-1');
    return (await c.keys()).map((r) => r.url).filter((x) => /[?&]sha=/.test(x));
  });
  {
    await step('echo abc | grep -c b'); // grep is a catalog module
    const [url] = await cached();
    modules.length = 0;
    if (url) await p.evaluate(async (x) => {
      await (await caches.open('inkshell-files-1')).delete(x);
      await (await fetch(x)).arrayBuffer();
    }, url);
    for (let i = 0; i < 50 && !(await cached()).includes(url); i++) await p.waitForTimeout(200);
    const again = (await cached()).includes(url);
    const once = url && again && modules.length === 1 && modules[0][1] === 'no-cache';
    check(once, `2d. a catalog module is kept by sw.js only: ${JSON.stringify(modules)}, in its cache: ${again}`);
  }
  // 3. no network at all: the server stops
  await p.goto('about:blank'); await p.waitForTimeout(2000);
  await new Promise((r) => { srv.close(() => r()); for (const s of socks) s.destroy(); });
  b = await boot('');
  check(/Alpine Linux/.test(b.screen), `3. offline (server stopped): page opened and Linux started (boot ${b.ms} ms, kernel ${dlms(b.screen)} ms)`);
  const v = await step('echo OK=$((40+2))');
  check(v('OK') === '42', '3. offline: the shell answers');
  const g = await step('echo N=$(echo abc | grep -c b) V=$(grep --version 2>&1 | head -n 1 | tr " " _)');
  check(g('N') === '1' && /GNU/.test(g('V') || ''), `3. offline: a catalog module runs, from the cache of sw.js: grep says ${g('V')}`);
  // the code of /mnt folders is loaded only when one is opened: also without a network
  const mounted = await p.evaluate(async () => {
    const src = [{ path: 'off/a.txt', file: new File(['from a folder'], 'a.txt') }];
    addMount({ root: '/mnt/off', dir: null, src, files: new Map(), list: '', ro: false, overlay: true });
    for (let i = 0; i < 100 && !(window.__uk.mounts || []).includes('/mnt/off'); i++) await new Promise((r) => setTimeout(r, 200));
    return (window.__uk.mounts || []).join();
  });
  const m = await step('echo OK=$(cat /mnt/off/a.txt | tr " " _)');
  check(m('OK') === 'from_a_folder', `3. offline: a folder of the device opens (mounted: ${mounted || 'none'})`);
} catch (e) {
  check(false, String(e && e.message || e));
  for (const l of DM.slice(-6)) note('log ' + l);
  try { note('terminal: ' + (await text()).trim().split('\n').slice(-3).join(' | ').slice(0, 220)); } catch (x) {}
}
if (ctx) await ctx.close().catch(() => {});
try { srv.close(); } catch (e) {}
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'} [${TAG}]`);
const s = ['=== SUMMARY ===', ...out].join('\n'); console.log(s); fs.writeFileSync('offline1-summary.txt', s + '\n');
process.exit(ok ? 0 : 1);
