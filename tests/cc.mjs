// item CC: C compiling on the unkernel page: apk add clang (catalog, WebAssembly clang), cc m.c, run the result.
// usage: BROWSER=webkit node tests/cc.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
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
}).listen(8138);
const checks = []; let err = '';
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms) { // the end marker is built by the shell, so the typed line never matches it
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo MC${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`MC${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  return { out, s: Math.round((Date.now() - t0) / 100) / 10, done: out.includes(`MC${k}-2E`) };
}
const rc = (r, tag = 'RC') => (new RegExp(tag + '=(\\d+)').exec(r.out) || [])[1];
const tail = (r) => r.out.trim().split('\n').slice(-4).join(' | ').slice(0, 220);
try {
  const net = `&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`;
  await p.goto(`http://localhost:8138/index.html?engine=unkernel${net}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(3000);
  await run('mkdir -p /tmp/cc && cd /tmp/cc', 20000);
  // no room: a filler leaves ~60 MB, apk add clang must say so plainly (needs/free), not "unpack failed", and not retry
  let r = await run('rm -f /data/.ccfill; f=$(df -k /data | awk "NR==2{print \\$4}"); fallocate -l $(( (f - 61440) * 1024 )) /data/.ccfill; df -k /data | tail -1; apk add clang; echo RC=$?; rm -f /data/.ccfill', 900000);
  ok('no room: plain message', r.done && /not enough room on the disk: needs about \d+ MB, \d+ MB free/.test(r.out) && !/unpack failed|retrying/.test(r.out) && /RC=1/.test(r.out), `${r.s} s, ${tail(r)}`);
  console.log(r.out.trim().split('\n').slice(-8).join('\n'));
  r = await run('apk add clang 2>&1 | tail -n 3; command -v cc; echo CV=$?; df -k /data | tail -1', 900000);
  ok('apk add clang', r.done && /CV=0/.test(r.out), `${r.s} s, ${tail(r)}`);
  r = await run('printf "int main(){return 42;}" > m.c && time cc m.c -o mc; echo CC=$?; ls -la mc; ./mc; echo RUN=$?', 300000);
  ok('cc m.c; ./mc = 42', r.done && /RUN=42/.test(r.out), `${r.s} s, ${tail(r)}`);
  console.log(r.out);
  r = await run("printf '#include <stdio.h>\\nint main(void){printf(\"hi %%d!\", 6*7);return 0;}\\n' > h.c && cat h.c && time cc -O2 h.c -o h && ./h", 300000);
  ok('cc hello stdio', r.done && /hi 42/.test(r.out), `${r.s} s, ${tail(r)}`);
  console.log(r.out);
  await run('cd /; rm -rf /tmp/cc', 20000);
} catch (e) { err = String(e && e.stack || e).slice(0, 300); }
const good = checks.filter((c) => c.pass).length, all = !err && checks.length > 0 && good === checks.length;
const sum = ['=== SUMMARY ===', `${TAG} CC: apk add clang, cc m.c, run`, ...checks.map((c) => `${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`),
  `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(all ? 0 : 1);
