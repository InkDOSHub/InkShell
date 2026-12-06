// Item C2 (measurement): Claude Code from install to first screen, typed in the InkShell page terminal, in REAL Safari (macOS,
// safaridriver). Page from the checkout, swap 4096 MB (S3), guest RAM 384 MB, internet through the page's Wisp relay.
// NO API key anywhere. Writes c2-summary.txt after every step (partial results survive a timeout). Exit 0 unless the harness breaks.
// Started from the T4 big-swap test (since removed).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const DRV = 'safari', SAFARI = true;
const TAG = SAFARI ? 'CI-Safari-macOS' : 'CI-WebKit';
const GB = process.env.SWAPGB || '4';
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
  await ev(`send(${JSON.stringify(`${cmd}; echo C2E${id}$((1+1))\r`)})`);
  const s = await until(new RegExp(`^C2E${id}2\\s*$`, 'm'), ms);
  return s == null ? '' : s.slice(0, s.search(new RegExp(`^C2E${id}2`, 'm'))).replace(/\s+/g, ' ');
};

let err = '', est = {}, info = {}, done = false, ran = false, boot = 0, guestSwap = '?', screen = '', crashed = false;
const rows = []; // {name, rc, sec, rss, fp, swapMB, note}
const dog = setTimeout(() => { err += 'watchdog: no end after 65 min; '; say('WATCHDOG'); finish(); }, 65 * 60000);
const lastRow = () => rows[rows.length - 1];
// guest swap used (MB) from /proc/meminfo, printed as "SW <total_kB> <free_kB>"
const SWCMD = 'echo SW $(grep -E "^Swap(Total|Free):" /proc/meminfo | tr -s " " | cut -d" " -f2 | tr "\\n" " ")';
const swapUsed = (s) => { const m = /SW (\d+) (\d+)/.exec(s); return m ? Math.round((+m[1] - +m[2]) / 1024) : null; };
const store = () => ev('const e=await navigator.storage.estimate(); return {q:Math.round(e.quota/1048576), u:Math.round(e.usage/1048576), alive:window.__c2alive===1};').catch(() => null);

// one guest step: output to a file, show its tail, report rc; per-step time, WebContent RSS peak, footprint peak, swap used, storage
async function step(name, cmd, ms = 600000) {
  const id = ++seq;
  peak = memNow(); peakFp = 0;
  const t0 = Date.now();
  await ev('term.clear()');
  await ev(`send(${JSON.stringify(`( ${cmd} ) >/tmp/c2.out 2>&1; r=$?; tail -n 12 /tmp/c2.out | cut -c1-200; ${SWCMD}; echo C2E${id}$((1+1)) rc=$r\r`)})`);
  const s = await until(new RegExp(`^C2E${id}2 rc=\\d+\\s*$`, 'm'), ms);
  const sec = Math.round((Date.now() - t0) / 1000);
  const m = s && new RegExp(`^C2E${id}2 rc=(\\d+)`, 'm').exec(s);
  const fp = footprintNow(); if (fp > peakFp) peakFp = fp;
  const st = await store();
  const row = { name, rc: m ? +m[1] : null, sec, rss: peak, fp: peakFp, swapMB: s ? swapUsed(s) : null, quota: st && st.q, used: st && st.u, alive: st ? st.alive : false };
  if (!m) row.note = 'timeout ' + Math.round(ms / 1000) + ' s' + (st ? '' : ', page did not answer');
  if (!st || !st.alive) { crashed = true; row.note = (row.note || '') + ' PAGE GONE/RELOADED'; }
  rows.push(row);
  const tailTxt = s ? s.slice(0, s.search(new RegExp(`^C2E${id}2`, 'm'))).split('\n').filter(Boolean).slice(-6).join(' | ') : '';
  say(`step ${name}: ${JSON.stringify(row)}\n  ${tailTxt.slice(0, 700)}`);
  row.last = tailTxt.replace(/SW [\d ]+/, '').slice(-110);
  writeSummary();
  return { s: s || '', row };
}
const pad = (v, n) => String(v ?? '-').padEnd(n);
function summaryText() {
  const L = [];
  const okAll = rows.length >= 7 && rows.every((r) => r.rc === 0 || r.optional);
  L.push(`[${TAG}] ${done ? (okAll && !crashed ? 'OK' : 'PARTIAL/FAIL') : 'RUNNING'} C2 Claude Code install-to-run, ${ver}, guest 384 MB RAM, swap ${GB} GB; boot ${boot} ms; crash/reload: ${crashed ? 'YES' : 'no'}`);
  L.push(`[${TAG}] quota ${est.quotaMB} MB, used before ${est.usageMB} MB; swap chosen ${info.mb} MB (${info.why}); ${guestSwap}`);
  for (const r of rows) L.push(`[${TAG}] ${pad(r.name, 18)} rc ${pad(r.rc, 4)} ${pad(r.sec + ' s', 7)} RSS ${pad(r.rss, 5)} fp ${pad(r.fp || 'n/a', 5)} swap ${pad(r.swapMB, 5)} MB, used ${r.used} MB${r.note ? ' !' + r.note : ''}`);
  if (screen) L.push(`[${TAG}] first screen: ${screen.replace(/\s+/g, ' ').slice(0, 330)}`);
  if (err) L.push(`[${TAG}] NOTE: ${err.slice(0, 250)}`);
  return L.slice(0, 15).join('\n');
}
function writeSummary() { try { fs.writeFileSync('c2-summary.txt', summaryText() + '\n'); } catch (e) {} }

try {
  await goto(BASE + '?engine=unkernel&mem=384&swap=1&swapgb=' + GB);
  est = await ev('const e=await navigator.storage.estimate(); try{await navigator.storage.persist()}catch(x){} window.__c2alive=1; return {quotaMB:Math.round(e.quota/1048576), usageMB:Math.round(e.usage/1048576)};');
  say(`[${TAG}] storage ${JSON.stringify(est)}`);
  sampling = true;
  const t0 = Date.now();
  await ev("if (!w) $('start').click(); return 1");
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 300000))) throw new Error('no prompt');
  boot = Date.now() - t0;
  info = await ev('return (window.__uk||{}).swap||{}');
  say(`prompt after ${boot} ms; swap plan ${JSON.stringify(info)}`);
  let st = '';
  for (let i = 0; i < 20 && !/swap on|no swap/.test(st); i++) { st = await sh('cat /run/inksoc-swap /run/inksoc-zram 2>/dev/null; echo .', 30000); if (!/swap on|no swap/.test(st)) await sleep(3000); }
  guestSwap = ((/swap on[^)]*\)[^)]*\)|no swap[^\n]*/.exec(st) || ['swap ?'])[0]).slice(0, 90);
  ran = true;
  await ev('window.__c2alive=1; return 1');
  writeSummary();
  const ENVV = 'export DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 CI= ; unset ANTHROPIC_API_KEY';
  const row0 = (await step('net check', 'wget -q -T 20 -O - http://example.com | grep -o -m1 "Example Domain"; df -m / | tail -n 1; free -m | head -n 2', 90000)).row;
  row0.optional = true;
  await step('apk add nodejs', 'apk add nodejs; node --version', 600000);
  const npmr = await step('npm present', 'command -v npm || { apk add npm 2>&1 | tail -n 2; command -v npm; }; npm --version', 600000);
  await step('npm i -g claude', `${ENVV}; npm i -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code`, 1800000);
  const CL = '"$(npm prefix -g)/bin/claude"';
  await step('claude --version', `${ENVV}; ${CL} --version`, 300000);
  await step('claude --help', `${ENVV}; ${CL} --help | head -n 8`, 300000);
  // interactive: first screen without any key. Ctrl+C twice, then check the shell is back.
  {
    peak = memNow(); peakFp = 0;
    const t1 = Date.now();
    await ev('term.clear()');
    await ev(`send(${JSON.stringify(`${ENVV}; ${CL}\r`)})`);
    let s = null;
    const re = /(Choose the text style|Let's get started|Welcome to Claude|Select login method|Do you trust|Press Enter to continue|theme|Login|API key|Sign in)/i;
    for (;;) {
      s = await text();
      if (re.test(s)) { await sleep(4000); s = await text(); break; }
      if (/not found|No such file|Error:/i.test(s) && Date.now() - t1 > 15000) break;
      if (Date.now() - t1 > 420000) break;
      await sleep(1500);
    }
    const hit = !!(s && re.test(s));
    const sec = Math.round((Date.now() - t1) / 1000);
    screen = (s || '').split('\n').filter((l) => l.trim()).slice(0, 14).join(' / ');
    say('---- first screen ----\n' + (s || '').slice(0, 2500));
    await ev('send("\\x03")'); await sleep(1500); await ev('send("\\x03")'); await sleep(2500);
    const back = await sh('echo BACK$((20+1)); ' + SWCMD, 60000);
    const fp = footprintNow(); if (fp > peakFp) peakFp = fp;
    const stq = await store();
    const gone = !stq || !stq.alive; if (gone) crashed = true;
    rows.push({ name: 'claude first screen', rc: hit ? 0 : 1, sec, rss: peak, fp: peakFp, swapMB: swapUsed(back), used: stq && stq.u, note: (hit ? '' : 'no first screen detected; ') + (/BACK21/.test(back) ? 'quit ok' : 'shell not back after Ctrl+C') + (gone ? ' PAGE GONE' : '') });
    writeSummary();
  }
} catch (e) { err += String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
finish();
async function finish() {
  if (done) return; done = true;
  clearTimeout(dog); clearInterval(tick); if (tickFp) clearInterval(tickFp);
  sampling = false;
  const sum = summaryText();
  fs.writeFileSync('c2-summary.txt', sum + '\n');
  say('=== SUMMARY ===\n' + sum);
  try { await drv.quit(); } catch (e) {}
  srv.close();
  process.exit(0);
}
