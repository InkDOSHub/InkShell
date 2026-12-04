// item B2-cal (owner, iPad): Settings > Memory > Calibrate reloaded the tab and left the terminal frozen. In WebKit: calibrate stops
// at 512 MB (no reload), Linux starts again and runs a command; then a reload with bogus saved values and an unfinished
// previous start must boot at the safe default (256 MB, 1 core) to a prompt that runs a command.
// usage: BROWSER=webkit node tests/b2-calibrate.mjs   (repo root; GitHub Actions only)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8126);
const WK = process.env.BROWSER === 'webkit';
const browser = await (WK ? webkit : chromium).launch();
const tag = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
p.on('pageerror', (e) => console.log('[page error]', e.message));
p.on('dialog', (d) => d.accept());
const names = []; let bad = 0;
const check = (ok, n, extra = '') => { names.push((ok ? 'OK   ' : 'FAIL ') + n); if (!ok) { bad++; console.log('FAIL ' + n + '\n' + extra); } };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return true; if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + s.slice(-1500)); return false; } await p.waitForTimeout(250); } };
const upMs = async (ms) => { const t0 = Date.now(); const ok = await p.waitForFunction(() => !!w && localStorage.getItem('inkshell-boot') === null, null, { timeout: ms, polling: 250 }).then(() => true, () => false); return ok ? Date.now() - t0 : -1; };
const run = async (mark, ms) => { await p.evaluate((m) => send('echo ' + m + '-$((6*7))\r'), mark); return until(new RegExp(mark + '-42'), ms); };
let calib = {}, calMs = -1, up1 = -1, up2 = -1, up3 = -1, saved = {};
try {
  await p.goto('http://localhost:8126/index.html?engine=unkernel');
  await p.evaluate(() => { if (!w) $('start').click(); });
  up1 = await upMs(240000);
  check(up1 >= 0 && await run('first', 60000), 'boot to a prompt, the boot mark cleared, a command runs (' + up1 + ' ms)');
  await p.evaluate(() => openSettings());
  const t0 = Date.now();
  await p.click('#calib');
  await p.waitForFunction(() => { try { const c = JSON.parse(localStorage.getItem('inksoc-limits')).calib; return c && !c.running && c.mb > 0; } catch (e) { return false; } }, null, { timeout: 120000, polling: 250 }).catch(() => {});
  calMs = Date.now() - t0;
  calib = await p.evaluate(() => JSON.parse(localStorage.getItem('inksoc-limits') || '{}').calib || {});
  check(!calib.running && calib.mb > 0 && (!WK || (calib.capped && calib.mb <= 513)), 'calibrate ends without a reload (' + calib.mb + ' MB' + (calib.capped ? ', capped' : '') + ', ' + calMs + ' ms)', JSON.stringify(calib));
  up2 = await upMs(240000);
  check(up2 >= 0 && await run('aftercal', 60000), 'Linux starts again after calibrate and runs a command (' + up2 + ' ms)');
  if (WK) { const t7 = await p.evaluate(() => ({ mem: memEff(), text: $('mem-text').textContent })); check(t7.mem === 320 && /at least \d+ MB to spare/.test(t7.text), 'H7: a capped calibration keeps the default 320 MB, never more (' + t7.mem + ' MB)', JSON.stringify(t7)); }
  // the iPad case: the tab reloads with a bad saved value and a start that never reached the prompt
  await p.evaluate(() => {
    localStorage.setItem('uk-machine', JSON.stringify({ mem: 99999, memUser: true, cpus: 'x', disk: -1 }));
    localStorage.setItem('inksoc-limits', JSON.stringify({ minLimit: -5, calib: { mb: 'zz', running: true } }));
    localStorage.setItem('inkshell-boot', JSON.stringify({ at: Date.now() }));
    addEventListener('pagehide', () => localStorage.setItem('inkshell-alive', '320')); // item H7: as if Safari had closed the running tab
  });
  await p.reload();
  check(await until(/safe defaults, (256|320) MB of memory, 1 core|safe defaults, 384 MB/, 30000) && await until(/Machine: 1 CPU, (256|320|384) MiB of memory/, 240000), 'reload after an unfinished start: safe defaults (1 CPU, ' + (WK ? 320 : 384) + ' MiB)');
  up3 = await upMs(240000);
  check(up3 >= 0 && await run('reload', 60000), 'after the reload: prompt and a command runs (' + up3 + ' ms)');
  saved = await p.evaluate(() => ({ uk: JSON.parse(localStorage.getItem('uk-machine') || '{}'), lim: JSON.parse(localStorage.getItem('inksoc-limits') || '{}') }));
  if (WK) { const h7 = await p.evaluate(() => ({ mem: memEff(), user: !!UKP.memUser, text: $('mem-text').textContent })); check(h7.mem === 320 && !h7.user && /one step lower, 256 MB/.test(h7.text), 'H7: after a session closed without pagehide, Settings only suggests 256 MB, the setting stays ' + h7.mem + ' MB', JSON.stringify(h7)); }
  check(!('mem' in saved.uk) && !('disk' in saved.uk) && !('minLimit' in saved.lim) && !('calib' in saved.lim), 'bogus saved values dropped', JSON.stringify(saved));
} catch (e) { check(false, 'test ran', String(e && e.stack || e)); }
const summary = '=== SUMMARY ===\n' + names.join('\n') + `\n${names.length - bad}/${names.length} passed ${tag}; boot ${up1} ms, calibrate ${calMs} ms (${calib.mb || '?'} MB), restart ${up2} ms, safe-default boot ${up3} ms ${tag}`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + summary + '\n```\n');
await browser.close(); srv.close();
process.exit(bad ? 1 : 0);
