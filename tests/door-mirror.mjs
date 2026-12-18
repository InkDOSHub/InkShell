// item DOOR-CACHE: with no service worker (XeOS), the second start reads the terminal's files from the page's mirror, not the network.
// usage: BROWSER=chromium|webkit node tests/door-mirror.mjs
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
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'dm-')), { serviceWorkers: 'block' });
const p = ctx.pages()[0] || await ctx.newPage();
let hits = []; p.on('request', (r) => { const u = r.url(); if (/overlay\.tar|mirror\.txt|inkdos-setup|alpine\.erofs/.test(u) && u.startsWith('http')) hits.push(u.replace(/.*\//, '')); });
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
try {
  for (const round of [1, 2]) {
    hits = []; const t0 = Date.now();
    await p.goto('http://localhost:8139/index.html?engine=unkernel&net=0&swap=0');
    await p.evaluate(() => { if (!w) $('start').click(); });
    await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
    const ms = Date.now() - t0;
    await p.waitForFunction(() => window.__uk && window.__uk.wasiSteps && window.__uk.wasiSteps.mirror !== undefined, null, { timeout: 120000, polling: 500 }).catch(() => {});
    await p.evaluate(() => { term.clear(); send('echo RO$((40+2))UND\r'); });
    let out = ''; for (let i = 0; i < 40 && !/RO42UND/.test(out); i++) { await p.waitForTimeout(500); out = await screen(); }
    const st = await p.evaluate(() => ({ controlled: !!(navigator.serviceWorker && navigator.serviceWorker.controller), mirror: window.__uk.distroMirror }));
    console.log(`round ${round}: ${ms} ms to the prompt, requests ${JSON.stringify(hits)}, ${JSON.stringify(st)}`);
    check(!st.controlled && st.mirror === true, `round ${round}: no service worker, Alpine image from the mirror (${JSON.stringify(st)})`);
    check(/RO42UND/.test(out), `round ${round}: the shell answers`);
    if (round === 2) check(hits.length === 0, `round 2: nothing of the terminal's files from the network (${hits.length} requests: ${hits.join(' ')})`);
  }
} catch (e) { err = String(e).slice(0, 300); }
const ok = !err && checks.length === 5 && checks.every((c) => c.ok);
console.log(['=== SUMMARY ===', `${ok ? 'OK  ' : 'FAIL'} DOOR-MIRROR ${TAG}`, ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`), ...(err ? ['FAIL error: ' + err] : [])].join('\n'));
await ctx.close(); srv.close(); process.exit(ok ? 0 : 1);
