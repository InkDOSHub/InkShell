// Item STAB-CLOCK (owner 5/12, found by STAB-SPEED: date and /proc/uptime read the same before and after a 1-97 s command).
// Measure the guest clock vs the page clock on the real page (unkernel, WebKit, ?net=0), one browser, one rep:
//  1. guest date vs host time at one moment (offset); 2. sleep 2 (guest says vs page measured); 3. busy loop ~2-5 s
//  (date +%s and /proc/uptime vs page); 4. idle 10 s at the prompt (no command: date before/after vs page);
//  5. busybox `time` of the busy loop. A clock is OK when it moves within 20% of the page's time.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8195;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = []; const res = {};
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

let ctx = null, ok = true;
const row = (name, guestS, pageS) => { const good = guestS != null && pageS > 0 && Math.abs(guestS - pageS) <= Math.max(0.2 * pageS, 1.01); if (!good) ok = false; out.push(`${good ? 'OK  ' : 'FAIL'} ${name}: guest ${guestS ?? '?'} s vs page ${pageS == null ? "?" : pageS.toFixed(1)} s`); };
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'sc-')), { viewport: { width: 1200, height: 800 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const at = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return [Date.now(), s]; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); return [null, s]; } await p.waitForTimeout(50); } };
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!(await at(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))[0]) throw new Error('no prompt');
  await p.waitForTimeout(5000);
  let k = 0;
  // run a command between two screen markers; page time between them + KEY=value pairs
  const run = async (cmd, ms = 120000) => {
    const id = 'c' + (++k);
    await p.evaluate(() => term.clear()); await p.waitForTimeout(300);
    await p.evaluate((t) => send(t), `echo ${id}""-S; ${cmd}; echo ${id}""-E\r`);
    const [a] = await at(new RegExp('(?:^|\\n)' + id + '-S\\s*\\n'), 30000); const [b, s] = await at(new RegExp('(?:^|\\n)' + id + '-E\\s*\\n'), ms);
    const v = (key) => { const m = [...s.matchAll(new RegExp(key + '=([^\\s$]\\S*)', 'g'))]; return m.length ? m[m.length - 1][1] : undefined; };
    return { s: a && b ? (b - a) / 1000 : null, v, raw: s };
  };
  const UP = "$(cut -d' ' -f1 /proc/uptime)";
  // 1 offset
  let r = await run('echo GD=$(date +%s)'); const off = r.v('GD') ? +r.v('GD') - Date.now() / 1000 : null;
  out.push(`     1 guest date - host time at one moment: ${off == null ? '?' : off.toFixed(1) + ' s'}`);
  // 2 sleep
  r = await run(`a=$(date +%s); u=${UP}; sleep 2; b=$(date +%s); v=${UP}; echo DS=$((b-a)) US=$(awk -v a=$u -v b=$v 'BEGIN{printf "%.2f", b-a}')`);
  row('2 sleep 2, date', r.v('DS') != null ? +r.v('DS') : null, r.s); row('2 sleep 2, /proc/uptime', r.v('US') != null ? +r.v('US') : null, r.s);
  // 3 busy
  r = await run(`a=$(date +%s); u=${UP}; i=0; while [ $i -lt 40000 ]; do i=$((i+1)); done; b=$(date +%s); v=${UP}; echo DB=$((b-a)) UB=$(awk -v a=$u -v b=$v 'BEGIN{printf "%.2f", b-a}')`);
  row('3 busy shell loop, date', r.v('DB') != null ? +r.v('DB') : null, r.s); row('3 busy shell loop, /proc/uptime', r.v('UB') != null ? +r.v('UB') : null, r.s);
  // 4 idle at the prompt
  r = await run(`echo IA=$(date +%s) IU=${UP}`); const ia = +r.v('IA'), iu = +r.v('IU'); const t4 = Date.now();
  await p.waitForTimeout(10000);
  r = await run(`echo IB=$(date +%s) IV=${UP}`); const pg = (Date.now() - t4) / 1000;
  row('4 idle at the prompt, date', r.v('IB') ? +r.v('IB') - ia : null, pg); row('4 idle at the prompt, /proc/uptime', r.v('IV') ? +(+r.v('IV') - iu).toFixed(2) : null, pg);
  // 5 busybox time
  r = await run('time sh -c \'i=0; while [ $i -lt 40000 ]; do i=$((i+1)); done\' 2>&1 | tail -n 3 | tr "\\n" " " | sed "s/^/TM=/;s/ /_/g"');
  const tm = /real[_\s]*(?:(\d+)m)?\s*_*([\d.]+)s?/.exec(r.v('TM') || ''); const ts = tm ? (+(tm[1] || 0)) * 60 + +tm[2] : null;
  row('5 busybox time of the busy loop (real)', ts, r.s);
  out.push(`     5 time printed: ${(r.v('TM') || '?').replace(/_/g, ' ').slice(0, 80)}`);
  // 6 STAB-CLOCK-FIX proof: a busy loop in the background, the clock read from the foreground every ~4 s; page time is
  // taken when each reading appears, so the output delay cancels in the differences (guest delta / page delta per pair)
  await p.evaluate((t) => send(t), "(i=0; while [ $i -lt 400000 ]; do i=$((i+1)); done) & echo BG-STARTED\r");
  await at(/BG-STARTED/, 30000);
  const smp = [];
  for (let j = 0; j < 6; j++) {
    const id = 'u' + j;
    await p.evaluate((t) => send(t), `echo ${id}=$(cut -d' ' -f1 /proc/uptime)_$(date +%s)\r`);
    const [tA, sc] = await at(new RegExp(id + '=([\\d.]+)_(\\d+)'), 60000);
    const m = new RegExp(id + '=([\\d.]+)_(\\d+)').exec(sc || '');
    if (m) smp.push({ page: tA / 1000, up: +m[1], date: +m[2] });
    await p.waitForTimeout(4000);
  }
  if (smp.length >= 2) {
    const a = smp[0], b = smp[smp.length - 1], dp = b.page - a.page, du = b.up - a.up, dd = b.date - a.date;
    out.push(`     6 background busy loop, foreground reads: page ${dp.toFixed(1)} s, /proc/uptime ${du.toFixed(2)} s (${(100 * du / dp).toFixed(0)}%), date ${dd} s; samples ${smp.map((x) => (x.up - a.up).toFixed(1) + '/' + (x.page - a.page).toFixed(1)).join(' ')}`);
    if (du / dp < 0.9) ok = false;
  } else { ok = false; out.push('FAIL 6 fewer than 2 readings'); }
  await p.evaluate((t) => send(t), 'kill %1 2>/dev/null; echo BG-DONE\r');
} catch (e) { ok = false; out.push('FAIL ' + (e && e.message || e)); }
if (ctx) await ctx.close().catch(() => {});
srv.close();
out.push(`RESULT ${ok ? 'PASS (the guest clock moves with the page)' : 'FAIL (the guest clock is wrong somewhere above)'} [${TAG}]`);
const s = ['=== SUMMARY ===', ...out].join('\n'); say(s); fs.writeFileSync('stab-clock-summary.txt', s + '\n');
process.exit(0); // measurement: the SUMMARY says PASS/FAIL; the job stays green so the finding is read, not retried
