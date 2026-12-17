// item TERM-SNAP (owner 17/12: a closed tab must not lose the terminal's work): can the running Linux be saved and started again?
// Measures the unkernel SDK snapshot (time, size) and restores it after a page reload (?ukrestore=1).
// usage: BROWSER=chromium|webkit node tests/term-snap.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright'), pw = pwm.chromium ? pwm : pwm.default;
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
}).listen(8139);
const checks = []; let err = '';
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'taw-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms = 60000) { // the end marker is built by the shell, so the typed line never matches it
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo IN${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`IN${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  return out.slice(0, out.indexOf(`IN${k}-2E`) < 0 ? undefined : out.indexOf(`IN${k}-2E`)); // 'clear' wiped the typed line: what is left before the marker is the output
}



try {
  await p.goto('http://localhost:8139/index.html?engine=unkernel&net=0');
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(4000);
  await p.click('.xterm'); await p.keyboard.type('sleep 8'); await p.keyboard.press('Enter');
  await p.waitForTimeout(3000);
  const a = await p.evaluate(() => cmdBusy);
  check(a === true, `a typed "sleep 8" counts as a running command after 3 s: ${a}`);
  await p.waitForTimeout(8000);
  const b = await p.evaluate(() => cmdBusy);
  check(b === false, `back at the prompt it does not: ${b}`);
  await p.keyboard.type('echo hi'); await p.keyboard.press('Enter'); await p.waitForTimeout(2500);
  const c = await p.evaluate(() => cmdBusy);
  check(c === false, `a quick command leaves it off: ${c}`);
  await p.keyboard.type('cat'); await p.keyboard.press('Enter'); await p.waitForTimeout(2500);
  const d = await p.evaluate(() => cmdBusy); await p.keyboard.press('Control+C'); await p.waitForTimeout(2500);
  const e = await p.evaluate(() => cmdBusy);
  check(d === true && e === false, `a program waiting (cat) counts, Ctrl+C ends it: ${d} then ${e}`);
} catch (e) { err = String(e).slice(0, 300); }
const ok = !err && checks.length >= 4 && checks.every((c) => c.ok);
const sum = ['=== SUMMARY ===', `${ok ? 'OK  ' : 'FAIL'} TERM-AWAKE ${TAG}`, ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`), ...(err ? ['FAIL error: ' + err] : [])].join('\n');
console.log(sum); fs.writeFileSync('term-awake-summary.txt', sum + '\n');
await ctx.close(); srv.close(); process.exit(ok ? 0 : 1);
