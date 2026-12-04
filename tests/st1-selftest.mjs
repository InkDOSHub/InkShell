// item ST1: Settings > Memory > "Test memory on this device" runs to the end in WebKit with ?selftest=small (8 MB downloads through
// the relay, memtest 64/128/256/384M, 256 MB room probe (the full mode has no cap and goes until the tab is closed)), every step ok, the report shows; then a test left "running" (as if Safari had
// closed the tab mid-step) is reported on the next load with the step's name. usage: BROWSER=webkit node tests/st1-selftest.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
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
}).listen(8133);
const names = []; let bad = 0, report = '';
const check = (ok, n, extra = '') => { names.push((ok ? 'OK   ' : 'FAIL ') + n); if (!ok) { bad++; console.log('FAIL ' + n + '\n' + extra); } };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'st1-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
p.on('pageerror', (e) => console.log('[page error] ' + e.message));
try {
  await p.goto('http://localhost:8133/index.html?engine=unkernel&selftest=small');
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  await p.evaluate(() => openSettings());
  const t0 = Date.now();
  await p.click('#selftest');
  await p.waitForFunction(() => { try { const r = JSON.parse(localStorage.getItem('inkshell-selftest-last')); return r && !r.running; } catch (e) { return false; } }, null, { timeout: 900000, polling: 1000 }).catch(() => {});
  const r = await p.evaluate(() => JSON.parse(localStorage.getItem('inkshell-selftest-last') || 'null'));
  report = await p.evaluate(() => $('st-out').textContent);
  console.log(report);
  const steps = (r && r.steps) || [];
  check(!!r && steps.length === 7 && steps.every((x) => x.ok), 'self-test ran every step ok in ' + Math.round((Date.now() - t0) / 1000) + ' s (' + steps.length + ' steps)', JSON.stringify(r));
  check(/Tab survived every step/.test(report) && !(await p.evaluate(() => $('st-copy').hidden)), 'report shown with Copy result');
  await p.evaluate(() => localStorage.setItem('inkshell-selftest', JSON.stringify({ at: Date.now(), running: true, step: 'memtest 450M', steps: [] })));
  await p.reload();
  await p.waitForTimeout(2000);
  const k = await p.evaluate(() => $('st-out').textContent);
  check(/TAB CLOSED by the browser during: memtest 450M/.test(k), 'a test cut short is reported on the next load with its step', k);
  if (WK) { // item PRIV1: a small storage quota (private tab) boots with no swap disk, zram only
    await p.evaluate(() => localStorage.removeItem('inkshell-selftest-last'));
    await p.goto('http://localhost:8133/index.html?engine=unkernel&swapsmall=1');
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 }).catch(() => {});
    const scr = await p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
    check(/no swap disk: small storage quota/.test(scr) && /zram only/.test(scr), 'PRIV1: small quota (private tab) boots without a swap disk, zram only', scr.split('\n').filter((l) => /swap/.test(l)).join(' | ').slice(0, 300));
  }
} catch (e) { check(false, 'test ran', String(e && e.stack || e)); }
const sum = ['=== SUMMARY ===', ...names, `${names.length - bad}/${names.length} passed ${TAG}`, ...report.split('\n').slice(1, 10).map((l) => TAG + ' ' + l)].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close();
process.exit(bad ? 1 : 0);
