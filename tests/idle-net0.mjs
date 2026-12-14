// item IDLE-NET0: with ?net=0 a WebAssembly program started after ~20 s idle hung (found in XEOS-MEM2 #551, WebKit and Chromium).
// NET (default 0), IDLE seconds (default 25). usage: BROWSER=webkit NET=0 IDLE=25 node tests/idle-net0.mjs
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
}).listen(8139);
const checks = []; let err = '';
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'idn-')), { viewport: { width: 1200, height: 900 } });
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

const NET = process.env.NET || '0', IDLE = +(process.env.IDLE || 25);
const logs = []; p.on('console', (m) => { const t = m.text(); if (/inkwasi|wasi|vsock|1031/i.test(t)) logs.push(t.slice(0, 200)); });
try {
  await p.goto(`http://localhost:8139/index.html?engine=unkernel&net=${NET}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(4000);
  const coi = await p.evaluate(() => self.crossOriginIsolated);
  const a = await run("printf 'b\\na\\n' | sort | head -n 1; ls /run/inksoc-wasi-up 2>&1; cat /proc/uptime");
  check(/^a\s*$/m.test(a), `sort runs before idle (net=${NET}, isolated ${coi}): ${JSON.stringify(a.trim().slice(0, 80))}`);
  const t0 = Date.now(); await p.waitForTimeout(IDLE * 1000);
  const b = await run("printf 'b\\na\\n' | sort | head -n 1; ls /run/inksoc-wasi-up 2>&1; cat /proc/uptime", 45000);
  check(/^a\s*$/m.test(b), `sort runs after ${IDLE} s idle in ${((Date.now() - t0) / 1000 - IDLE).toFixed(1)} s: ${JSON.stringify(b.trim().slice(0, 80))}`);
  if (!/^a\s*$/m.test(b)) { await p.evaluate(() => send('\x03')); await p.waitForTimeout(1500); const c = await run('ps -o pid,stat,args | grep -v grep | grep -E "sort|inkwasi" ; cat /proc/net/vsock 2>/dev/null | head; uptime', 20000); console.log('guest after hang:\n' + c); }
} catch (e) { err = String(e).slice(0, 300); }
console.log('page logs:\n' + logs.slice(-30).join('\n'));
const ok = !err && checks.length >= 2 && checks.every((c) => c.ok);
const sum = ['=== SUMMARY ===', `${ok ? 'OK  ' : 'FAIL'} IDLE-NET0 ${TAG} net=${NET} idle ${IDLE} s`, ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`), ...(err ? ['FAIL error: ' + err] : [])].join('\n');
console.log(sum); fs.writeFileSync('idle-net0-summary.txt', sum + '\n');
await ctx.close(); srv.close(); process.exit(ok ? 0 : 1);
