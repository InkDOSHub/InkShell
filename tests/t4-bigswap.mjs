// Item T4 (measurement): `memtest 3G` on the S3 page with a multi-GB swap disk, guest RAM 384 MB.
// DRIVER=safari: real Safari on macOS via safaridriver (selenium-webdriver), page memory = WebContent RSS / footprint.
// DRIVER=webkit: Playwright WebKit on Linux (persistent context); runs memtest only when the origin quota is >= 3500 MB. PSS.
// Writes t4-<DRIVER>-summary.txt. Measurement only: exit 0 unless the harness itself breaks.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const DRV = process.env.DRIVER || 'webkit', SAFARI = DRV === 'safari';
const TAG = SAFARI ? 'CI-Safari-macOS' : 'CI-WebKit';
const GB = process.env.SWAPGB || '4', MT = process.env.MEMTEST || '3G';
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
}).listen(8131);
const BASE = 'http://localhost:8131/index.html';
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- memory sampling ----
let peak = 0, peakFp = 0, base = 0, samples = 0;
function memNow() {
  let t = 0;
  try {
    if (SAFARI) {
      for (const l of execSync('ps -axo pid=,rss=,command=', { encoding: 'utf8' }).split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
        if (m && /com\.apple\.WebKit\.WebContent/.test(m[3])) t += +m[2] / 1024;
      }
    } else {
      for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(l);
        if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[2]) || /\bnode\b|bwrap|xdg-dbus|Xvfb/.test(m[2])) continue;
        try { t += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1] / 1024; } catch (e) {}
      }
    }
  } catch (e) {}
  return Math.round(t);
}
function footprintNow() { // macOS only: physical footprint of the WebContent processes (best effort)
  let t = 0;
  try {
    for (const l of execSync('ps -axo pid=,command=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || !/com\.apple\.WebKit\.WebContent/.test(m[2])) continue;
      try {
        const o = execSync(`sudo -n footprint -p ${m[1]} 2>&1 | head -n 40`, { encoding: 'utf8', timeout: 8000 });
        const f = /Footprint:\s+([\d.]+)\s*(KB|MB|GB)/i.exec(o) || /phys_footprint:\s+([\d.]+)\s*(KB|MB|GB)/i.exec(o);
        if (f) t += +f[1] * ({ KB: 1 / 1024, MB: 1, GB: 1024 })[f[2].toUpperCase()];
      } catch (e) {}
    }
  } catch (e) {}
  return Math.round(t);
}
let sampling = false;
const tick = setInterval(() => { if (!sampling) return; const m = memNow(); samples++; if (m > peak) peak = m; }, 1000);
const tickFp = SAFARI ? setInterval(() => { if (!sampling) return; const f = footprintNow(); if (f > peakFp) peakFp = f; }, 4000) : null;

// ---- driver ----
let ctx = null, page = null, drv = null, ver = DRV;
if (SAFARI) {
  const { Builder } = await import('selenium-webdriver');
  drv = await new Builder().forBrowser('safari').build();
  await drv.manage().setTimeouts({ script: 60000, pageLoad: 90000 });
  try { ver = 'Safari ' + (await drv.getCapabilities()).get('browserVersion'); } catch (e) {}
} else {
  const pw = await import(process.env.PW || 'playwright');
  ctx = await pw.webkit.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 't4-')), { viewport: { width: 1400, height: 900 } });
  ver = ctx.browser() ? 'WebKit ' + ctx.browser().version() : 'WebKit';
  page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', (e) => say('[page error] ' + e.message));
  page.on('crash', () => { err += 'page crashed; '; say('[page crash]'); });
  page.on('console', (m) => { const t = m.text(); if (/\[host\]|inksoc-uk-setup|swap|Quota/i.test(t)) say('[console] ' + t.slice(0, 300)); });
}
// code = a function body (may await, may return a JSON-able value)
const ev = (code, ms = 30000) => {
  const run = SAFARI
    ? drv.executeAsyncScript(`const cb=arguments[arguments.length-1]; (async()=>{${code}})().then(cb,e=>cb({__err:String(e)}))`).then((v) => { if (v && v.__err) throw new Error(v.__err); return v; })
    : page.evaluate(`(async()=>{${code}})()`);
  return Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms')), ms))]);
};
const goto = (u) => SAFARI ? drv.get(u) : page.goto(u);
const text = () => ev("const b=term.buffer.active; let s=''; for(let i=0;i<b.length;i++) s+=b.getLine(i).translateToString(true)+'\\n'; return s;").then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await sleep(500); } };
let seq = 0;
const sh = async (cmd, ms = 60000) => {
  const id = ++seq; await ev('term.clear()');
  await ev(`send(${JSON.stringify(`${cmd}; echo T4E${id}$((1+1))\r`)})`);
  const s = await until(new RegExp(`^T4E${id}2\\s*$`, 'm'), ms);
  return s == null ? '' : s.slice(0, s.search(new RegExp(`^T4E${id}2`, 'm'))).replace(/\s+/g, ' ');
};

let err = '', est = {}, info = {}, boot = 0, st = '', zst = '', idle = 0, mt = null, ran = false;
let done = false;
const dog = setTimeout(() => { err += 'watchdog: no end after 55 min; '; say('WATCHDOG'); finish(); }, 55 * 60000);
try {
  await goto(BASE + '?engine=unkernel&mem=384&swap=1&swapgb=' + GB);
  est = await ev('const e=await navigator.storage.estimate(); let p=null; try{p=await navigator.storage.persist()}catch(x){} let o=false; try{await navigator.storage.getDirectory(); o=true}catch(x){} return {quotaMB:Math.round(e.quota/1048576), usageMB:Math.round(e.usage/1048576), persisted:p, opfs:o, isolated:self.crossOriginIsolated};');
  say(`[${TAG}] storage estimate ${JSON.stringify(est)}`);
  if (!SAFARI && est.quotaMB < 3500) {
    err = `quota ${est.quotaMB} MB < 3500 MB: ${MT} not run on Linux WebKit`;
    say(err);
  } else {
    base = memNow();
    sampling = true;
    const t0 = Date.now();
    await ev("if (!w) $('start').click(); return 1");
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 300000))) throw new Error('no prompt');
    boot = Date.now() - t0;
    info = await ev('return (window.__uk||{}).swap||{}');
    say(`prompt after ${boot} ms; swap plan ${JSON.stringify(info)}`);
    for (let i = 0; i < 20 && !/swap on|no swap/.test(st); i++) { st = await sh('cat /run/inksoc-swap /run/inksoc-zram 2>/dev/null; echo .', 30000); if (!/swap on|no swap/.test(st)) await sleep(3000); }
    zst = (/(?:no )?zram on[^)]*\)|no zram[^\n]*/.exec(st) || ['-'])[0];
    st = (/swap on[^)]*\)[^)]*\)|no swap[^\n]*/.exec(st) || ['?'])[0];
    say(`guest: ${st}; ${zst}`);
    await sleep(8000);
    idle = memNow(); peak = Math.max(peak, idle);
    say(`[${TAG}] idle ${idle} MB`);
    ran = true;
    await ev('term.clear()');
    const t1 = Date.now();
    await ev(`send(${JSON.stringify(`memtest ${MT}; echo T4D$?\r`)})`);
    let last = '';
    for (;;) {
      const s = await text(), m = /^memtest (OK|FAIL)[^\n]*/m.exec(s);
      const lines = s.split('\n').filter((l) => /^memtest: \d+ MB/.test(l));
      if (lines.length) last = lines[lines.length - 1];
      if (m && /^T4D\d+\s*$/m.test(s)) { mt = { res: m[0], rc: +/^T4D(\d+)/m.exec(s)[1], ms: Date.now() - t1, last, all: lines.filter((l) => /touched/.test(l)).pop() || '' }; break; }
      if (/^T4D\d+\s*$/m.test(s)) { mt = { res: 'no result line', rc: +/^T4D(\d+)/m.exec(s)[1], ms: Date.now() - t1, last }; break; }
      if (Date.now() - t1 > 45 * 60000) { mt = { res: 'timeout 45 min', rc: null, ms: Date.now() - t1, last }; break; }
      await sleep(2000);
    }
    say(`memtest: ${JSON.stringify(mt)}`);
    if (SAFARI) { const f = footprintNow(); if (f > peakFp) peakFp = f; }
  }
} catch (e) { err += String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
finish();
async function finish() {
  if (done) return; done = true;
  clearTimeout(dog); clearInterval(tick); if (tickFp) clearInterval(tickFp);
  sampling = false;
  const memLbl = SAFARI ? 'WebContent RSS' : 'PSS';
  const touched = mt && /(\d+) MB touched/.exec(mt.res || ''), mb = touched ? +touched[1] : null;
  const okRun = !!(mt && /^memtest OK/.test(mt.res || '') && mt.rc === 0);
  const mbs = mb && mt.ms ? Math.round(mb / (mt.ms / 1000)) : null;
  const sum = [
    `[${TAG}] ${ran ? (okRun ? 'OK' : 'FAIL') : 'SKIP'} T4 memtest ${MT} on 384 MB guest RAM, swapgb=${GB} (${ver}); boot ${boot} ms`,
    `[${TAG}] quota ${est.quotaMB} MB, used ${est.usageMB} MB, persisted ${est.persisted}, OPFS ${est.opfs}, isolated ${est.isolated}`,
    `[${TAG}] swap chosen: ${info.mb} MB (${info.why}); backend ${info.backend}; guest: ${st}; ${zst}`,
    `[${TAG}] memtest: rc ${mt ? mt.rc : '-'}, ${mt ? mt.res.slice(0, 200) : 'not run'}`,
    `[${TAG}] time ${mt ? Math.round(mt.ms / 1000) : '-'} s total (write+read), ${mbs ?? '-'} MB/s overall; last progress: ${mt ? (mt.last || '').slice(0, 120) : '-'}`,
    `[${TAG}] ${memLbl}: base before boot ${base} MB, idle ${idle} MB, PEAK ${peak} MB (${samples} samples, 1 s)${SAFARI ? `; footprint peak ${peakFp || 'n/a'} MB` : ''}`,
    ...(err ? [`[${TAG}] NOTE: ${err.slice(0, 300)}`] : []),
  ].join('\n');
  fs.writeFileSync(`t4-${DRV}-summary.txt`, sum + '\n');
  say('=== SUMMARY ===\n' + sum);
  try { if (SAFARI) await drv.quit(); else await ctx.close(); } catch (e) {}
  srv.close();
  process.exit(0);
}
