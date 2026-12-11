// SQLITE-IMPORT: `sqlite3 .import` of a 100k-row CSV failed only on Safari (owner's iPhone, realbench step 8:
// "call_indirect to a signature that does not match"); Node and Chromium passed, a 2-row .import passed on the iPhone.
// Reproduce on the unkernel page: 2 rows, 100k rows into a file DB, 100k rows into :memory:, 100k rows inside one transaction.
// One browser per run (BROWSER=webkit, else Chromium; PW = path of the playwright package). usage: node tests/sqlite-import.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const { chromium, webkit } = await import(process.env.PW || 'playwright');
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
}).listen(8121);
const BASE = 'http://localhost:8121/index.html';
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => { errs.push(e.message); say('[page error] ' + e.message); });
p.on('console', (m) => { const t = m.text(); if (/call_indirect|signature|\[inkwasi\]|error/i.test(t)) { errs.push(t.slice(0, 300)); say('[console] ' + t.slice(0, 300)); } });
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
const send = (t) => p.evaluate((t) => send(t), t);
let seq = 0;
async function sh(cmd, cap = 60000) {
  const id = ++seq;
  await p.evaluate(() => term.clear());
  await send(`${cmd}; echo SQE${id}$((1+1))\r`);
  return until(new RegExp(`SQE${id}2\\s*\\n`), cap);
}
const rows = []; let bad = 0, err = '';
try {
  await p.goto(BASE + '?engine=unkernel');
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  const ready = await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  if (!ready || (await p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
  await send('apk add sqlite 2>&1 | tail -n 2; echo apk-$((1+1))\r');
  if (!(await until(/^apk-2\s*$/m, 300000))) throw new Error('apk add sqlite');
  const v = await sh('sqlite3 -version 2>&1 | head -1; sha256sum /usr/local/bin/sqlite3 2>/dev/null | cut -c1-16', 60000);
  say(`[${TAG}] sqlite3: ${(v || '').trim().split('\n').slice(-3).join(' | ')}`);
  await sh(`cd /root && /bin/busybox awk 'BEGIN { srand(1); for (i = 0; i < 100000; i++) printf "10.%d.%d.%d,GET,/p%d,%d,%d\\n", int(rand()*4), int(rand()*16), int(rand()*32), int(rand()*10), 200 + int(rand()*4)*100, int(rand()*50000) }' > big.csv && printf '1.1.1.1,GET,/a,200,10\\n2.2.2.2,POST,/b,404,20\\n' > small.csv && wc -l big.csv small.csv`, 120000);
  // realbench step 8 exactly (mklog + csv + one sqlite3 call with .import and 3 queries); onetrue-awk as realbench installs it
  await send('apk add onetrue-awk 2>&1 | tail -n 1; echo apk2-$((1+1))\r'); await until(/^apk2-2\s*$/m, 300000);
  await sh(`cd /root && awk 'BEGIN { srand(7); split("GET GET GET GET POST", m, " "); split("/ /index.html /api/v1/items /api/v1/users /static/app.js /static/style.css /login /search /img/logo.png /docs", p, " "); split("200 200 200 200 200 200 304 301 404 500", c, " "); for (i = 0; i < 100000; i++) printf "10.%d.%d.%d - - [10/Dec/2026:%02d:%02d:%02d +0000] \\"%s %s HTTP/1.1\\" %s %d\\n", int(rand() * 4), int(rand() * 16), int(rand() * 32), int(i / 4200) % 24, int(i / 70) % 60, i % 60, m[int(rand() * 5) + 1], p[int(rand() * 10) + 1], c[int(rand() * 10) + 1], int(rand() * 50000) }' > access.log && awk '{ gsub(/"/, "", $6); print $1 "," $6 "," $7 "," $9 "," $10 }' access.log > log.csv && wc -l log.csv && head -2 log.csv`, 180000);
  const CASES = [
    ['realbench step 8 (one call: .import + 3 queries)', 'rm -f log.db; sqlite3 log.db "create table hits(ip, method, page, code integer, bytes integer);" ".mode csv" ".import log.csv hits" "select count(*), count(distinct ip) from hits;" "select page, count(*) n from hits group by page order by n desc limit 1;" "select code, sum(bytes) from hits where code >= 400 group by code;"', '404\\|\\d+'],
    ['2 rows, file DB', 'rm -f s.db; sqlite3 s.db "create table h(ip, m, p, c integer, b integer);" ".mode csv" ".import small.csv h" "select count(*) from h;"', '2'],
    ['100k rows, file DB', 'rm -f b.db; sqlite3 b.db "create table h(ip, m, p, c integer, b integer);" ".mode csv" ".import big.csv h" "select count(*) from h;"', '100000'],
    ['100k rows, :memory:', 'sqlite3 :memory: "create table h(ip, m, p, c integer, b integer);" ".mode csv" ".import big.csv h" "select count(*) from h;"', '100000'],
    ['100k rows, file DB, no .import (INSERT ... SELECT from a CTE)', 'rm -f c.db; sqlite3 c.db "create table h(x); with recursive n(i) as (select 1 union all select i+1 from n where i < 100000) insert into h select i from n; select count(*) from h;"', '100000'],
  ];
  for (const [name, cmd, want] of CASES) {
    const n0 = errs.length, t0 = Date.now();
    const s = await sh(`${cmd} 2>&1 | tail -n 3; echo "rc=$?"`, 300000);
    const out = (s || '').replace(/SQE\d+2\s*$/, '').trim().split('\n').filter((l) => !/^\s*$/.test(l) && !/echo SQE/.test(l)).slice(-3).join(' / ');
    const ok = !!s && new RegExp(`(^|\\n)${want}\\s*\\n`).test(s);
    rows.push({ name, ok, ms: Date.now() - t0, out: out.slice(0, 200), trap: errs.slice(n0).join(' | ').slice(0, 200) });
    if (!ok) bad++;
    say(`[${TAG}] ${name}: ${ok ? 'OK' : 'FAIL'} (${Date.now() - t0} ms) ${out}`);
  }
} catch (e) { err = String(e && e.stack || e); say('ERROR ' + err); bad++; }
await browser.close().catch(() => {});
const sum = ['=== SUMMARY ===', `SQLITE-IMPORT [${TAG} ${ver}]: ${bad ? bad + ' FAIL' : 'OK'}`,
  ...rows.map((r) => `${r.ok ? 'OK  ' : 'FAIL'} ${r.name}: ${r.ms} ms${r.ok ? '' : ' | ' + r.out + (r.trap ? ' | ' + r.trap : '')}`),
  err ? 'ERROR: ' + err.split('\n')[0] : ''].filter(Boolean).join('\n');
say(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum + '\n');
srv.close();
process.exit(bad ? 1 : 0);
