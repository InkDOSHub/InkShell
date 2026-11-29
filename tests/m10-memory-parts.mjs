// Item M10 (measure only): where the browser memory of the unkernel engine goes (the owner's memory gate failed in M6: peak <= 700 MB).
// Per browser (BROWSER=webkit|chromium) and per ?mem= (384 default, 256, 192), in the real page (?engine=unkernel):
//   PSS per browser process (UI, web content, network, GPU, other; from /proc/PID/smaps_rollup) at: empty page, idle after boot,
//   after `apk add --native python3`, after `python3 -c pass`, and at the peak of b.py L1+L2 (the sample with the highest total PSS);
//   in-page numbers: every WebAssembly.Memory the page created (the kernel's wasm64 Memory buffer.byteLength), WebAssembly Workers
//   alive (created - terminated, page.workers()) and the Memory of each program Worker, JS heap (Chromium only), the /mnt piece cache
//   (mnt-fs.js stats), navigator.storage usage (IndexedDB disk, on disk not RAM), guest `free -m`.
// Test-only hooks (no served file changes): addInitScript wraps WebAssembly.Memory and Worker; the local server appends `self.__mem = mem`
// to wasi.js so a Worker's program Memory can be read with page.workers()[i].evaluate.
// Every number is [CI-WebKit] or [CI-Chromium]. WebKit on Linux (Playwright) is not iPad Safari. Exit 1 only when the default run could not be measured.
// usage: BROWSER=webkit node tests/m10-memory-parts.mjs   (repo root)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (u.pathname === '/wasi.js') { // test hook: expose the program Memory to page.workers()[i].evaluate
    const s = fs.readFileSync(p, 'utf8').replace('mem = inst.exports.memory;', 'mem = inst.exports.memory; self.__mem = mem;');
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(s) }); res.end(s); return;
  }
  const size = fs.statSync(p).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8127);
const BASE = 'http://localhost:8127/index.html';

const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const MEMS = (process.env.MEMS || '384,256,192').split(',').map(Number);
const MB = (b) => Math.round(b / 1048576);

// ---- browser processes: PSS / RSS by class ----
function classOf(args) {
  if (/^(bwrap|xdg-dbus-proxy|Xvfb|xvfb)/.test(args)) return null;
  if (WK) { if (/WebProcess/.test(args)) return 'web'; if (/NetworkProcess/.test(args)) return 'net'; if (/GPUProcess/.test(args)) return 'gpu'; return 'ui'; } // WPE/GTK WebKit: WPEWebProcess, WPENetworkProcess, ...
  const t = /--type=([\w-]+)/.exec(args);
  if (!t) return 'ui';
  if (t[1] === 'renderer') return 'web';
  if (t[1] === 'gpu-process') return 'gpu';
  if (t[1] === 'utility' && /network/i.test(args)) return 'net';
  return 'other';
}
function procs() {
  const o = { ui: 0, web: 0, net: 0, gpu: 0, other: 0, total: 0, rss: 0, n: 0 }, list = [];
  try {
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[3]) || /\bnode\b/.test(m[3])) continue;
      const c = classOf(m[3]);
      if (!c) continue;
      let kb = 0;
      try { kb = +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) { continue; }
      o[c] += kb / 1024; o.total += kb / 1024; o.rss += +m[2] / 1024; o.n++; list.push(c + ' ' + Math.round(kb / 1024) + ' ' + m[3].replace(/\s+--.*/, '').split('/').slice(-2).join('/').slice(0, 70));
    }
  } catch (e) {}
  for (const k of Object.keys(o)) o[k] = Math.round(o[k]);
  if (process.env.PSLIST) say('  processes: ' + list.join(' | '));
  return o;
}

// ---- in-page numbers ----
const INIT = () => {
  try {
    const mems = (window.__mems = []);
    const M = WebAssembly.Memory;
    WebAssembly.Memory = new Proxy(M, { construct(t, a, nt) { const m = Reflect.construct(t, a, nt); try { mems.push({ m, d: a[0] }); } catch (e) {} return m; } });
    const ws = (window.__ws = { made: 0, ended: 0, urls: [] });
    const W = window.Worker;
    window.Worker = new Proxy(W, { construct(t, a, nt) {
      const w = Reflect.construct(t, a, nt); ws.made++; ws.urls.push(String(a[0]).slice(0, 48));
      const term = w.terminate.bind(w); w.terminate = () => { ws.ended++; term(); }; return w;
    } });
  } catch (e) {}
};
async function inpage(p) {
  const one = p.evaluate(async () => {
    const o = { mems: (window.__mems || []).map(({ m }) => { let b = -1; try { b = m.buffer.byteLength; } catch (e) {} return b; }), made: window.__ws ? window.__ws.made : -1, ended: window.__ws ? window.__ws.ended : -1,
      heap: performance.memory ? performance.memory.usedJSHeapSize : null, heapTotal: performance.memory ? performance.memory.totalJSHeapSize : null };
    try { const n = performance.getEntriesByType('resource').map((e) => e.name).find((x) => /\/mnt-fs\.js/.test(x)); if (n) o.mnt = (await import(n)).stats; } catch (e) {}
    try { const s = await navigator.storage.estimate(); o.idb = s.usage; } catch (e) {}
    return o;
  }).catch(() => null);
  const o = await Promise.race([one, new Promise((r) => setTimeout(() => r(null), 2500))]);
  if (!o) return null;
  const wm = [];
  try { for (const w of p.workers()) wm.push(await Promise.race([w.evaluate(() => (self.__mem ? self.__mem.buffer.byteLength : -1)), new Promise((r) => setTimeout(() => r(-2), 1000))]).catch(() => -2)); } catch (e) {}
  o.workers = wm; // per live Worker: Memory bytes of its program, -1 = no program loaded (idle spare), -2 = not readable
  return o;
}

async function freeMb(t) { // guest view: `free -m`
  await t.p.waitForTimeout(1500);
  await t.p.evaluate(() => term.clear());
  await t.send('free -m; echo free-done\r');
  const s = await t.until(/free-done\s*\n/, 30000);
  const m = s && [...s.matchAll(/^Mem:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/gm)].pop();
  return m ? { total: +m[1], used: +m[2], free: +m[3], cache: +m[5], avail: +m[6] } : null;
}

async function page(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.addInitScript(INIT);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-2000)); return null; } await p.waitForTimeout(250); } };
  const send = (t) => p.evaluate((t) => send(t), t);
  const t0 = Date.now();
  await p.goto(url);
  await p.evaluate(() => { if (!w) $('start').click(); });
  return { ctx, p, text, until, send, t0 };
}
function parseB(s) {
  const totals = {}, hashes = {};
  for (const m of s.matchAll(/^(L\d) => shell [\d.]+s \| python [\d.]+s \| total ([\d.]+)s/gm)) totals[m[1]] = +m[2];
  const i = s.lastIndexOf('etapa (segundos)');
  if (i >= 0) for (const ln of s.slice(i).split('\n').slice(1)) {
    const m = /^(.{22})((?:\s+(?:[\d.]+|-))+)\s+(\S+)\s*$/.exec(ln);
    if (!m) break;
    hashes[m[1].trim()] = m[3];
  }
  return { totals, hashes };
}

async function runOne(mem) {
  const R = { mem, snaps: {} };
  const browser = await (WK ? webkit : chromium).launch();
  R.ver = browser.version();
  try {
    const snap = async (name, p, extra) => { R.snaps[name] = { ps: procs(), ip: await inpage(p), ...(extra || {}) }; say(`[${TAG}] mem=${mem} ${name}: PSS ${JSON.stringify(R.snaps[name].ps)} ip ${JSON.stringify(R.snaps[name].ip)}`); };
    { // empty page: the browser's own floor
      const c = await browser.newContext(); const p = await c.newPage(); await p.goto('about:blank'); await p.waitForTimeout(1500);
      R.snaps.empty = { ps: procs() }; await c.close();
    }
    const t = await page(browser, BASE + '?engine=unkernel&mem=' + mem);
    const ok = await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000);
    R.boot = ok ? Date.now() - t.t0 : -1;
    if (!ok) throw new Error('no prompt');
    const ready = await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
    if (!ready || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
    await t.p.waitForTimeout(4000);
    await snap('idle', t.p, { free: await freeMb(t) });
    await t.p.evaluate(async () => {
      const f = async (u, n) => new File([await (await fetch(u)).blob()], n);
      addMount({ root: '/mnt/cat', dir: null, files: new Map(), list: '', ro: true, src: [{ path: 'cat/b.py', file: await f('/tests/bench/b-compare/b.py', 'b.py') }] });
    });
    await t.p.waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/cat'), null, { timeout: 30000 });
    await t.send('apk add --native python3 2>&1 | tail -n 1; python3 -c "import os,sys; print(\'py-ok\', os.uname().machine)"; echo apk-done\r');
    if (!(await t.until(/py-ok aarch64[\s\S]*apk-done\s*\n/, 300000))) throw new Error('apk add python3');
    await t.p.waitForTimeout(1500);
    await snap('apk', t.p);
    await t.p.evaluate(() => term.clear());
    await t.send('python3 -c pass; echo pp-rc=$?\r');
    await t.until(/pp-rc=\d+\s*\n/, 60000);
    await snap('python-pass', t.p, { free: await freeMb(t) });
    // b.py L1+L2 with a sampler: ps/smaps every second, in-page numbers each tick; the peak = the sample with the highest total PSS
    let peak = null, peakRss = 0, stop = false, busy = false, last = null;
    const t0b = Date.now();
    const tick = async () => {
      if (busy) return; busy = true;
      try { const ps = procs(); peakRss = Math.max(peakRss, ps.rss); const ip = await inpage(t.p); if (ip) last = ip; if (!peak || ps.total > peak.ps.total) peak = { ps, ip: last, at: Date.now() - t0b }; } finally { busy = false; }
    };
    const timer = setInterval(() => { if (!stop) tick(); }, 1000);
    await t.p.evaluate(() => term.clear());
    await t.send('cd /tmp && SCALES=0.05,0.25 BUDGET=1500 python3 /mnt/cat/b.py; echo bm-rc=$?\r');
    const s = await t.until(/bm-rc=\d+\s*\n/, 12 * 60000);
    stop = true; clearInterval(timer);
    R.snaps.peak = peak || { ps: procs(), ip: null }; R.peakRss = peakRss;
    say(`[${TAG}] mem=${mem} L2 peak: PSS ${JSON.stringify(R.snaps.peak.ps)} ip ${JSON.stringify(R.snaps.peak.ip)}`);
    if (!s) throw new Error('b.py timeout');
    R.b = parseB(s);
    if (!R.b.totals.L2) say('---- b.py gave no L2 ----\n' + s.slice(-2000));
    await t.p.waitForTimeout(2000);
    await snap('after', t.p, { free: await freeMb(t) });
    await t.ctx.close();
  } catch (e) { say('ERROR mem=' + mem + ' ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
  await browser.close().catch(() => {});
  return R;
}

// WebAssembly catalog programs (the page's real default: python3, jq run as WASM in Workers): 4 python3 + 8 jq alive at once (mem=384 only)
async function runWasm() {
  const R = { snaps: {} };
  const browser = await (WK ? webkit : chromium).launch();
  try {
    const t = await page(browser, BASE + '?engine=unkernel&mem=384');
    if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
    if (!(await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false)) || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('catalog not ready');
    await t.send('apk add jq 2>&1 | tail -n 1; apk add python3 2>&1 | tail -n 1; python3 -c "print(\'wpy-ok\')"; echo wapk-done\r');
    if (!(await t.until(/wapk-done\s*\n/, 300000))) throw new Error('apk add (WASM)');
    await t.p.waitForTimeout(2000);
    const snap = async (name) => { R.snaps[name] = { ps: procs(), ip: await inpage(t.p) }; say(`[${TAG}] wasm ${name}: PSS ${JSON.stringify(R.snaps[name].ps)} ip ${JSON.stringify(R.snaps[name].ip)}`); };
    await snap('wasm-idle');
    await t.p.evaluate(() => term.clear());
    await t.send('(for i in 1 2 3 4; do python3 -c "import time; time.sleep(8)" & done; for i in 1 2 3 4 5 6 7 8; do (sleep 8 | jq .) & done; wait; echo wbg-done) &\r');
    let peak = null;
    for (let i = 0; i < 5; i++) { await t.p.waitForTimeout(1200); const ps = procs(), ip = await inpage(t.p); if (!peak || ps.total > peak.ps.total) peak = { ps, ip }; }
    R.snaps['wasm-peak'] = peak; say(`[${TAG}] wasm peak: PSS ${JSON.stringify(peak.ps)} ip ${JSON.stringify(peak.ip)}`);
    await t.until(/wbg-done\s*\n/, 120000);
    await t.p.waitForTimeout(1500);
    await snap('wasm-after');
    await t.ctx.close();
  } catch (e) { say('ERROR wasm ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
  await browser.close().catch(() => {});
  return R;
}

const runs = [];
process.env.PSLIST = '1';
for (const mem of MEMS) runs.push(await runOne(mem));
const wasm = await runWasm();

// ---- report ----
const ver = runs.find((r) => r.ver)?.ver || '?';
const hashOf = (r) => r.b && r.b.totals.L2 ? JSON.stringify(r.b.hashes) : null;
const base = runs[0] && hashOf(runs[0]);
const md = [`### M10 memory parts [${TAG} ${ver}], PSS in MB (smaps_rollup), one job`, ''];
md.push('| ?mem= | boot ms | L1 s | L2 s | L2 hashes = ?mem 384 | peak PSS (ui/web/net/gpu/other = total) | peak RSS |', '|---|---|---|---|---|---|---|');
for (const r of runs) {
  const pk = r.snaps.peak && r.snaps.peak.ps;
  md.push(`| ${r.mem} | ${r.boot ?? '-'} | ${r.b?.totals.L1 ?? '-'} | ${r.b?.totals.L2 ?? '-'} | ${r.err && !r.b ? 'ERR ' + r.err : hashOf(r) ? (hashOf(r) === base ? 'same' : 'DIFFERENT') : 'no hashes'} | ${pk ? `${pk.ui}/${pk.web}/${pk.net}/${pk.gpu}/${pk.other} = **${pk.total}**` : '-'} | ${r.peakRss ? Math.round(r.peakRss) : '-'} |`);
}
for (const r of runs) {
  md.push('', `#### ?mem=${r.mem}: PSS per process class by stage [${TAG}]`, '', '| stage | ui | web content | network | gpu | other | total | processes |', '|---|---|---|---|---|---|---|---|');
  for (const k of ['empty', 'idle', 'apk', 'python-pass', 'peak', 'after']) { const s = r.snaps[k]; if (s) md.push(`| ${k} | ${s.ps.ui} | ${s.ps.web} | ${s.ps.net} | ${s.ps.gpu} | ${s.ps.other} | **${s.ps.total}** | ${s.ps.n} |`); }
  md.push('', `In-page numbers [${TAG}]:`, '', '| stage | WebAssembly.Memory buffers (MB) | Workers made/ended/live | live Workers: program Memory (MB; -1 none, -2 unreadable) | JS heap used/total (MB) | /mnt cache peak (MB) | storage usage (MB, IndexedDB on disk) | guest used/cache/total (MB) |', '|---|---|---|---|---|---|---|---|');
  for (const k of ['idle', 'apk', 'python-pass', 'peak', 'after']) {
    const s = r.snaps[k]; if (!s) continue; const i = s.ip;
    if (!i) { md.push(`| ${k} | not readable | | | | | | |`); continue; }
    md.push(`| ${k} | ${i.mems.map((b) => b < 0 ? '?' : MB(b)).join(' + ') || '-'} | ${i.made}/${i.ended}/${(i.workers || []).length} | ${(i.workers || []).map((b) => b < 0 ? b : MB(b)).join(', ') || '-'} | ${i.heap != null ? MB(i.heap) + '/' + MB(i.heapTotal) : 'n/a (no performance.memory)'} | ${i.mnt ? (i.mnt.peakCache / 1048576).toFixed(1) : '-'} | ${i.idb != null ? MB(i.idb) : '-'} | ${s.free ? `${s.free.used}/${s.free.cache}/${s.free.total}` : '-'} |`);
  }
}
md.push('', `#### WebAssembly catalog programs: 4 python3 + 8 jq running at once, ?mem=384 [${TAG}]`, '', '| stage | ui | web content | network | gpu | other | total | live Workers | program Memory per Worker (MB; -1 none, -2 unreadable) | Workers made/ended |', '|---|---|---|---|---|---|---|---|---|---|');
for (const k of ['wasm-idle', 'wasm-peak', 'wasm-after']) { const s = wasm.snaps[k]; if (!s) continue; const i = s.ip || {}; md.push(`| ${k} | ${s.ps.ui} | ${s.ps.web} | ${s.ps.net} | ${s.ps.gpu} | ${s.ps.other} | **${s.ps.total}** | ${(i.workers || []).length} | ${(i.workers || []).map((b) => b < 0 ? b : MB(b)).join(', ') || '-'} | ${i.made ?? '-'}/${i.ended ?? '-'} |`); }
if (wasm.err) md.push('', 'WASM run error: ' + wasm.err);
const ok = runs[0] && runs[0].b && runs[0].b.totals.L2;
md.push('', `Verdict: ${ok ? 'measured' : 'default run NOT measured'}; all numbers [${TAG}]; WebKit on Linux is not iPad Safari.`);
const out = md.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close();
process.exit(ok ? 0 : 1);
// round 2
