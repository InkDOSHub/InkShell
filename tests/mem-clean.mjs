// item MEM-CLEAN (owner 19/12: "the page, not iOS, should control the memory"; measure first): how much of the page's memory a
// clean restart gives back. Work makes the page grow (JS garbage WebKit keeps until a rare full GC, guest RAM touched once stays
// resident because WebAssembly memory never shrinks, program Workers and compiled modules). A TERM-SNAP save + reload + Continue
// keeps the session and drops all of that. Measures the WebKit web process PSS (MB, smaller is better):
//   A fresh boot -> B peak during work -> C 30 s after work -> D after save + reload + Continue -> E plain reload (floor)
// Work (no network): dd 300 MB of random data into ~, sha256sum it (busybox and the default one), memtest 400M.
// usage: BROWSER=webkit node tests/mem-clean.mjs   (WORK_MB=300 MEMTEST=400M)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const WORK_MB = +(process.env.WORK_MB || 300), MEMTEST = process.env.MEMTEST || '400M', Q = process.env.Q ?? 'net=0';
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
}).listen(8140);

function webPss() { // MB, web content process(es) of the browser
  let kb = 0;
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[2]) || !/WebProcess|--type=renderer/.test(m[2]) || /^(bwrap|xdg-dbus-proxy)/.test(m[2])) continue;
      try { kb += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) {}
    }
  } catch (e) {}
  return Math.round(kb / 1024);
}
let peak = 0; const sampler = setInterval(() => { peak = Math.max(peak, webPss()); }, 500);

const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'memclean-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms = 60000) {
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo MC${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`MC${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  const i = out.indexOf(`MC${k}-2E`);
  return { out: (i < 0 ? out : out.slice(0, i)).trim(), done: i >= 0, s: ((Date.now() - t0) / 1000).toFixed(1) };
}
const boot = async (extra) => {
  await p.goto(`http://localhost:8140/index.html?engine=unkernel&${Q}${extra}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
};
const settle = async (sec) => { await p.waitForTimeout(sec * 1000); return webPss(); };
const R = {}, lines = []; let err = '';
const say = (s) => { console.log(s); lines.push(s); };
try {
  await boot('');
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  R.A = await settle(10); say(`A fresh boot: ${R.A} MB`);
  peak = 0;
  const steps = [
    [`write ${WORK_MB} MB`, `dd if=/dev/urandom of=$HOME/mc.bin bs=1M count=${WORK_MB} 2>&1 | tail -n 1`, 600],
    ['busybox sha256sum', 'busybox sha256sum ~/mc.bin | cut -c1-16', 600],
    ['sha256sum (default, WebAssembly if it switched)', 'command -v sha256sum; sha256sum ~/mc.bin | cut -c1-16', 600],
    [`memtest ${MEMTEST}`, `memtest ${MEMTEST} 2>&1 | tail -n 2`, 900],
    ['guest memory', 'free -m | head -3'],
  ];
  for (const [name, cmd, sec = 60] of steps) {
    const before = webPss(), r = await run(cmd, sec * 1000), after = webPss();
    say(`--- ${name} (${r.s} s, PSS ${before} -> ${after} MB${r.done ? '' : ', NOT FINISHED'})\n${r.out.split('\n').slice(-4).join('\n')}`);
  }
  R.B = peak; say(`B peak during work: ${R.B} MB`);
  R.C = await settle(30); say(`C 30 s after work: ${R.C} MB`);
  // clean restart: save the session (TERM-SNAP), reload, Continue
  const t0 = Date.now();
  const sv = await p.evaluate(async () => { const t = performance.now(); const a = await __uk.snapSave(); return { a, ms: Math.round(performance.now() - t), snap: __uk.snap }; });
  const fileMB = await p.evaluate(async () => { try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('inkshell-snap'); return +((await (await d.getFileHandle('snap.bin')).getFile()).size / 1048576).toFixed(1); } catch (e) { return -1; } });
  say(`save: ${JSON.stringify(sv)}, snapshot file ${fileMB} MB`);
  await boot('&ukrestore=1');
  await p.waitForFunction(() => !!w && window.__uk && (window.__uk.bootStep === 'kernel up' || /fail|error/i.test(String(window.__uk.bootStep))), null, { timeout: 240000, polling: 300 }).catch(() => {});
  const rs = await p.evaluate(() => ({ step: __uk.bootStep, restoring: __uk.restoring, booted: ukBooted }));
  await p.waitForTimeout(1500);
  const chk = await run('busybox sha256sum ~/mc.bin | cut -c1-16; free -m | sed -n 2p', 600000);
  const restartS = ((Date.now() - t0) / 1000).toFixed(1);
  R.D = await settle(10); say(`D after save + reload + Continue: ${R.D} MB (restored: ${JSON.stringify(rs)}; ${restartS} s incl. a re-read of the file)\n${chk.out}`);
  R.restored = !!(rs.restoring && rs.booted && chk.done);
  // floor: a plain reload, new session (no Continue)
  await boot('&ukrestore=0');
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  R.E = await settle(10); say(`E plain reload, new session: ${R.E} MB`);
  await run('rm -f ~/mc.bin', 60000);
} catch (e) { err = String(e && e.stack || e).slice(0, 400); }
clearInterval(sampler);
const g = (a, b) => (R[a] && R[b] ? `${R[a] - R[b]} MB` : '?');
const ok = !err && R.A && R.B && R.C && R.D && R.E && R.restored;
const sum = ['=== SUMMARY ===', `${TAG} MEM-CLEAN: page memory (web process PSS, MB, smaller is better) and what a clean restart gives back`, ...lines,
  `A fresh ${R.A} | B work peak ${R.B} | C after work ${R.C} | D after clean restart ${R.D} | E plain reload ${R.E}`,
  `left after work (C - A): ${g('C', 'A')}; given back by the clean restart (C - D): ${g('C', 'D')}; restart vs new session (D - E): ${g('D', 'E')}`,
  `RESULT ${ok ? 'OK (measure)' : 'FAIL'}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(ok ? 0 : 1);
