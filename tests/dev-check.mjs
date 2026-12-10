// Item DEV-CHECK: the guest command `inkcheck` on the real page (unkernel, ?net=0), one browser profile kept on disk like Safari:
//  1. DASH-SPAWN: boot, dash as /bin/sh, `inkcheck --step persist` 30 times, no failure (then BusyBox again)
//  2. `inkcheck --rounds 1` (small big-file and memory sizes so CI stays short; no network: step 4 may SKIP)
//  3. reload the page, `inkcheck --after` (marker, 256 KB data file and edited file must survive; new boot id)
// The SUMMARY has both scores. Hard checks: no hang, core steps (1 boot, 2 file, 3 edit, 6 find, 8 offline, 10 marker) OK, every --after step OK.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8191;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = []; let ok = true;
const check = (c, msg) => { out.push(`${c ? 'OK  ' : 'FAIL'} ${msg}`); if (!c) ok = false; };
const note = (msg) => out.push(`     ${msg}`);

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

const URL0 = `http://localhost:${PORT}/index.html?engine=unkernel&net=0${process.env.SWAPDISK ? '&swapdisk=' + process.env.SWAPDISK : ''}`; // SWAPDISK=1: kernel in a Web Worker (the WebKit default) also in Chromium
const PROMPT = /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m;
const WARN = /did not start|I\/O error|copy in memory|NOT saved|failed/i;
let ctx = null, p = null, prof = null;
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
let lastScr = '';
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { let s = ''; try { s = await text(); } catch (e) {} if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); lastScr = s; return null; } await p.waitForTimeout(250); } };
let k = 0;
// run a command in the guest terminal, return its screen text (up to the end marker) or null
const run = async (cmd, ms) => {
  const id = 'e' + (++k);
  await p.evaluate(() => term.clear()); await p.waitForTimeout(300);
  await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`);
  return await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms);
};
const rows = (s) => [...(s || '').matchAll(/^\[\s*(\d+)\]\s+(OK|FAIL|SKIP)\s+(.+?)\s+(\d+) ms\s+(.*)$/gm)].map((m) => ({ n: +m[1], st: m[2], name: m[3], ms: +m[4], why: m[5].trim() }));
const score = (s) => { const m = /SCORE: (\d+)\/(\d+) OK \((\d+)%\)/.exec(s || ''); return m ? { ok: +m[1], of: +m[2], pct: +m[3] } : null; };
// boot this page; returns { ms, warn } or null (no prompt)
const boot = async (how) => {
  const t0 = Date.now();
  if (how === 'reload') await p.reload(); else await p.goto(URL0);
  await p.evaluate(() => { if (!w) $('start').click(); });
  const s = await until(PROMPT, 120000);
  const r = s ? { ms: Date.now() - t0, warn: ((s.match(new RegExp('[^\\n]*(?:' + WARN.source + ')[^\\n]*', 'gi')) || []).slice(0, 2).join(' | ')).slice(0, 160) } : null;
  if (s) await p.waitForTimeout(3000);
  return r;
};

try {
  prof = fs.mkdtempSync(path.join(os.tmpdir(), 'dvc-'));
  ctx = await (WK ? webkit : chromium).launchPersistentContext(prof, { viewport: { width: 1200, height: 800 } });
  p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  let b = await boot('goto');
  check(!!b, `boot ${b ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'} [${TAG}]`);
  // DASH-SPAWN: dash as /bin/sh, 30 scripts that start many commands (fork + chdir/dup2 right after the fork): none may fail
  await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 60000 }).catch(() => {}); // the WebAssembly host starts a little after the prompt
  const d = await run('sudo inksh dash 2>&1 | tail -n 1; inksh | head -n 1; bad=0; for i in $(seq 30); do INKCHECK_PREV="1 1" timeout 40 sh -x /usr/local/bin/inkcheck --step persist > /tmp/o.$i 2>&1 || bad=$((bad+1)); done; echo "DASHBAD=$bad"; sudo inksh busybox >/dev/null 2>&1', 600000);
  const db = /DASHBAD=(\d+)/.exec(d || '');
  for (const l of (d || lastScr).split('\n').filter((x) => /inksh|\/bin\/sh|DASHBAD/.test(x)).slice(-4)) note('dash: ' + l.trim().slice(0, 170));
  check(/\/bin\/sh is dash/.test(d || '') && db && +db[1] === 0, `dash as /bin/sh: ${db ? db[1] : '?'}/30 script runs failed (${(d || '').includes('/bin/sh is dash') ? 'dash on' : 'dash NOT on'})`);
  const t0 = Date.now();
  const s1 = await run('INKCHECK_BIG_MB=20 INKCHECK_MEM_MB=64 inkcheck --rounds 1 --device ci-' + TAG.toLowerCase(), 900000);
  if (!s1) for (const l of lastScr.split('\n').filter((x) => x.trim()).slice(-8)) note('screen: ' + l.slice(0, 170));
  const sc1 = score(s1), r1 = rows(s1);
  check(!!s1 && !!sc1, `inkcheck finished with a SCORE line in ${((Date.now() - t0) / 1000).toFixed(0)} s (no hang)`);
  for (const r of r1) note(`run 1 step ${r.n} ${r.name}: ${r.st} ${r.ms} ms ${r.why}`.slice(0, 190));
  for (const n of [1, 2, 3, 6, 8, 10]) { const r = r1.find((x) => x.n === n); check(!!r && r.st === 'OK', `run 1 core step ${n}: ${r ? r.st + ' ' + r.why.slice(0, 80) : 'missing'}`); }
  if (sc1) note(`run 1 SCORE: ${sc1.ok}/${sc1.of} OK (${sc1.pct}%), ${r1.filter((x) => x.st === 'SKIP').length} skipped [${TAG}]`);
  b = await boot('reload');
  check(!!b, `reload: boot ${b ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'}`);
  const s2 = await run('inkcheck --after', 300000);
  const sc2 = score(s2), r2 = rows(s2);
  check(!!s2 && !!sc2, 'inkcheck --after finished with a SCORE line');
  for (const r of r2) check(r.st === 'OK', `after step ${r.n} ${r.name}: ${r.st} ${r.why.slice(0, 90)}`);
  check(r2.length >= 5, `after: ${r2.length} steps listed`);
  if (sc2) note(`--after SCORE: ${sc2.ok}/${sc2.of} OK (${sc2.pct}%) [${TAG}]`);
  const log = await run('wc -l < ~/.inkcheck.log; cat /proc/sys/kernel/random/boot_id | cut -c1-8', 30000);
  check(/(^|\n)\s*2\s*\n/.test(log || ''), 'results of both runs appended to ~/.inkcheck.log (got: ' + (log || '').split('\n')[0].trim() + ')');
  if (sc1 && sc2) out.push(`     TOTAL ${sc1.ok + sc2.ok}/${sc1.of + sc2.of} OK (${Math.round(100 * (sc1.ok + sc2.ok) / (sc1.of + sc2.of))}%) [${TAG}]`);
} catch (e) { check(false, String(e && e.message || e)); }
if (ctx) await ctx.close().catch(() => {});
srv.close();
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'}`);
const s = ['=== SUMMARY ===', ...out].join('\n'); say(s); fs.writeFileSync('dev-check-summary.txt', s + '\n');
process.exit(ok ? 0 : 1);
