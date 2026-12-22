// item CLEANUP-STORAGE: the terminal must start when the browser refuses access to localStorage / sessionStorage
// (cookies and site data blocked: reading the property throws SecurityError). Before the fix one unguarded
// sessionStorage read in unkernel.js stopped the boot at "Checked browser features" for good.
// Here the refusal is simulated (the property getter throws Chrome's exact error); three modes, one fresh profile each.
// usage: BROWSER=webkit node tests/storage-denied.mjs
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
}).listen(8142);
const checks = []; let err = '';
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
for (const mode of ['session', 'both', 'none']) {
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-')), {});
  try {
    const p = ctx.pages()[0] || await ctx.newPage();
    const errs = [];
    p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
    p.on('dialog', (d) => d.accept().catch(() => {}));
    await p.addInitScript((m) => {
      const deny = (k) => () => { throw new DOMException(`Failed to read the '${k}' property from 'Window': Access is denied for this document.`, 'SecurityError'); };
      if (m !== 'none') Object.defineProperty(window, 'sessionStorage', { get: deny('sessionStorage'), configurable: true });
      if (m === 'both') Object.defineProperty(window, 'localStorage', { get: deny('localStorage'), configurable: true });
    }, mode);
    await p.goto(`http://localhost:8142/index.html?engine=unkernel&net=0`);
    await p.evaluate(() => { if (!w) $('start').click(); });
    const t0 = Date.now(); let up = false;
    try { await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 120000, polling: 500 }); up = true; } catch (e) {}
    const ms = Date.now() - t0;
    let echo = '';
    if (up) { await p.waitForTimeout(2000); await p.evaluate(() => send('echo SD-$((40+2))\r')); await p.waitForTimeout(2500); }
    const screen = await p.evaluate(() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); });
    echo = /^SD-42$/m.test(screen) ? 'shell answers' : 'no shell answer';
    const last = screen.split('\n').filter(Boolean).slice(-1)[0] || '';
    const name = { session: 'sessionStorage refused', both: 'localStorage and sessionStorage refused', none: 'storage allowed (control)' }[mode];
    ok(name, up && echo === 'shell answers', `${up ? 'prompt in ' + ms + ' ms' : 'no prompt in 120 s, last line: ' + last.slice(0, 80)}, ${echo}${errs.length ? ', page errors: ' + errs.length + ' (' + errs[0] + ')' : ''}`);
  } catch (e) { err = String(e && e.message || e).slice(0, 200); console.log('ERROR ' + err); }
  await ctx.close();
}
const good = checks.filter((c) => c.pass).length, all = !err && checks.length === 3 && good === 3;
const sum = ['=== SUMMARY ===', `${TAG} CLEANUP-STORAGE: the terminal starts with browser storage refused`, ...checks.map((c) => `${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`),
  `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
srv.close(); process.exit(all ? 0 : 1);
