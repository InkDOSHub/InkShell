// REALBENCH-CI: the owner's realbench (overlay/usr/local/bin/realbench) end to end on the unkernel page, with ?wasiprof=1.
// Answers three ROADMAP rows at once (Fila REALBENCH): SQLITE-SAFARI (does step 8 fail after the earlier steps here?),
// NOPROC-MEASURE (WebAssembly programs started and the average "before" = Linux fork/exec/connect per program),
// BUILD-BACKUP (step times). The guest has no network in CI: the lua tarball is fetched by the runner (LUA_TGZ) and imported
// through the page's Files > Import, then REALBENCH_TGZ points realbench at it.
// One browser per run (BROWSER=webkit, else Chromium; PW = playwright package path). usage: LUA_TGZ=file node tests/realbench-ci.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const { chromium, webkit } = await import(process.env.PW || 'playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { ...REAL_HEADERS, 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8123);
const BASE = 'http://localhost:8123/index.html';
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const p = await ctx.newPage();
const progs = new Map(); let nProg = 0;
p.on('pageerror', (e) => say('[page error] ' + e.message));
p.on('console', (m) => {
  const t = m.text(); const mm = /^\[inkwasi\] ([^\s:]+): (?!IO )/.exec(t);
  if (mm) { const n = mm[1].split('/').pop(); progs.set(n, (progs.get(n) || 0) + 1); nProg++; }
  else if (/call_indirect|signature|RuntimeError/i.test(t)) say('[console] ' + t.slice(0, 300));
});
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); s += (i && !l.isWrapped ? '\n' : '') + l.translateToString(!b.getLine(i + 1)?.isWrapped); } return s + '\n'; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-2500)); return null; } await p.waitForTimeout(500); } };
const send = (t) => p.evaluate((t) => send(t), t);
const lines = []; let bad = 0, err = '', rb = '', forkUs = NaN;
try {
  await p.goto(BASE + '?engine=unkernel&wasiprof=1');
  await p.evaluate(() => { if (!w) $('start').click(); });
  await mustBeIsolated(p);
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  const ready = await p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  if (!ready || (await p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
  // the lua tarball into /tmp/imp through Files > Import (as m14-files)
  await send('mkdir -p /tmp/imp; echo impdir-ready\r'); await until(/^impdir-ready\s*$/m, 30000);
  await p.evaluate(async () => { dlReq('/tmp/imp'); for (let i = 0; i < 100 && !/\/tmp\/imp/.test($('dl-path').textContent); i++) await new Promise((r) => setTimeout(r, 100)); });
  await p.evaluate(() => { window.__putDone = 0; });
  const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => $('imp').click())]);
  await fc.setFiles({ name: 'lua.tgz', mimeType: 'application/gzip', buffer: fs.readFileSync(process.env.LUA_TGZ) });
  await p.waitForFunction(() => window.__putDone > 0, null, { timeout: 60000 }).catch(() => {});
  await p.evaluate(() => $('dl-x').click());
  await send('ls -l /tmp/imp/lua.tgz; echo imp-done\r');
  if (!(await until(/^imp-done\s*$/m, 30000))) throw new Error('import of lua.tgz');
  // NOPROC-MEASURE: the Linux cost of one program start = 300 runs of the musl loader (a real ELF fork + exec: busybox
  // ash runs its own applets such as /bin/true without exec) minus 300 `:` (builtin), timed by the page: the guest clock
  // does not move inside a busy loop (date +%s%N gives the same value)
  const timed = async (cmd, tag) => { const t0 = Date.now(); await send(`${cmd}; echo ${tag}-$((1+1))\r`); for (let k = 0; k < 2400; k++) { if (new RegExp(`^${tag}-2\\s*$`, 'm').test(await text())) break; await p.waitForTimeout(50); } return Date.now() - t0; };
  await send('L=$(ls /lib/ld-musl-*.so.1 | head -1); clear\r'); await p.waitForTimeout(1000);
  const tExec = await timed('i=0; while [ $i -lt 300 ]; do $L >/dev/null 2>&1; i=$((i+1)); done', 'fe1');
  const tNone = await timed('i=0; while [ $i -lt 300 ]; do :; i=$((i+1)); done', 'fe2');
  forkUs = Math.round(1000 * (tExec - tNone) / 300);
  say(`forkexec ${tExec} ms vs ${tNone} ms for 300: ${forkUs}us each`);
  // install first (not timed by realbench either), then run it once
  await send('REALBENCH_TGZ=/tmp/imp/lua.tgz realbench; echo rb-$((1+1))\r');
  const out = await until(/^rb-2\s*$/m, 1500000);
  if (!out) throw new Error('realbench did not finish in 25 min');
  rb = out;
  const m = /REALBENCH v\d+ \S+ (.*?) total=(\d+) ok=(\d+)\/(\d+)/.exec(out);
  if (!m) { // REALBENCH-DIAG: the first Chromium run of #617 ended with no REALBENCH line and no clue: show what realbench printed
    const tail = out.slice(Math.max(0, out.search(/REALBENCH_TGZ=\/tmp\/imp/))).split('\n').filter((l) => l.trim() && !/wasiprof/.test(l)).slice(-25);
    say('realbench output without a REALBENCH line (last 25 lines):\n' + tail.join('\n'));
    throw new Error('no REALBENCH line; last: ' + (tail[tail.length - 2] || '').trim().slice(0, 160));
  }
  for (const ln of out.split('\n')) if (/^(extract|explore|edit|git|build|logs|python|sqlite|backup|script)\s+\d+/.test(ln)) lines.push(ln.trim().slice(0, 110));
  if (+m[3] !== +m[4]) bad++;
} catch (e) { err = String(e && e.stack || e); say('ERROR ' + err); bad++; }
await browser.close().catch(() => {});
// wasiprof blocks (each = the next 20 programs, printed on the terminal) that come after realbench's first step line:
// the programs realbench itself started (installs before it are left out), to the nearest 20
const rbRun = rb.slice(Math.max(0, rb.search(/^extract\s+\d+/m)));
const pf = [...rbRun.matchAll(/wasiprof (\d+) programs, average ms: before ([\d.]+) .*?\| hello ([\d.]+) \| start ([\d.]+) .*?\| run ([\d.]+) .*?\| end ([\d.]+)/g)].map((x) => x.slice(1).map(Number));
const pfN = pf.reduce((a, x) => a + x[0], 0), avg = (k) => pfN ? pf.reduce((a, x) => a + x[0] * x[k], 0) / pfN : NaN;
const pfB = avg(1), pfOver = avg(2) + avg(3) + avg(5), pfRun = avg(4);
// BRIDGE-WARM / BUILD-BACKUP: wasiprof blocks between two step lines belong to the later step (blocks are printed when
// they fill, so this is to the nearest 20 programs): per step, programs, bridge ms (hello+start+end) and run ms
const RX = /wasiprof (\d+) programs, average ms: before ([\d.]+) .*?\| hello ([\d.]+) \| start ([\d.]+) .*?\| run ([\d.]+) .*?\| end ([\d.]+)/g;
const perStep = []; { const re = /^(extract|explore|edit|git|build|logs|python|sqlite|backup|script)\s+\d+/gm; let last = Math.max(0, rb.search(/REALBENCH_TGZ=|installing/)), mm;
  while ((mm = re.exec(rb))) { const seg = rb.slice(last, mm.index); last = mm.index;
    const b = [...seg.matchAll(RX)].map((x) => x.slice(1).map(Number)); const n = b.reduce((a, x) => a + x[0], 0);
    perStep.push(`${mm[1]}: ${n} programs, bridge ${Math.round(b.reduce((a, x) => a + x[0] * (x[2] + x[3] + x[5]), 0))} ms, run ${Math.round(b.reduce((a, x) => a + x[0] * x[4], 0))} ms`); } }
const tot = +((/total of \d+ steps: (\d+) ms/.exec(rb) || [])[1] || NaN);
const top = [...progs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, c]) => n + ' ' + c).join(', ');
const sum = ['=== SUMMARY ===', `REALBENCH-CI [${TAG} ${ver}]: ${bad ? 'FAIL' : 'OK'} (total ${tot} ms, smaller is better)`, ...lines,
  `WebAssembly programs in realbench (wasiprof, nearest 20): ${pfN}; average ms each: before ${pfB.toFixed(1)} (gap since the last program: shell, busybox, fork, exec) | bridge hello+start+end ${pfOver.toFixed(1)} | run ${pfRun.toFixed(1)}`,
  `bridge split, average ms each: hello ${avg(2).toFixed(1)} | start (Worker, instantiate) ${avg(3).toFixed(1)} | end ${avg(5).toFixed(1)}`,
  `per step (wasiprof blocks, nearest 20): ${perStep.join('; ')}`,
  `Linux fork+exec per program (300 x musl loader minus 300 x :, page clock): ${Number.isFinite(forkUs) ? (forkUs / 1000).toFixed(1) : '?'} ms`,
  `NOPROC-MEASURE: ${pfN} x ${(forkUs / 1000).toFixed(1)} ms = ${Math.round(pfN * forkUs / 1000)} ms of ${tot} (${tot ? Math.round(100 * pfN * forkUs / 1000 / tot) : '?'}%; gate 10%; bridge overhead ${pfN} x ${pfOver.toFixed(1)} = ${Math.round(pfN * pfOver)} ms, ${tot ? Math.round(100 * pfN * pfOver / tot) : '?'}%)`,
  `most started: ${top}`, err ? 'ERROR: ' + err.split('\n')[0] : ''].filter(Boolean).join('\n');
// item BENCH-NORM: the same realbench natively (Alpine container on this runner, NATIVE_RB = its output): per step InkShell / native
let norm = '';
if (process.env.NATIVE_RB && fs.existsSync(process.env.NATIVE_RB)) {
  const kv = (t) => { const m = /REALBENCH v\d+ \S+ (.*?) total=(\d+)/.exec(t || ''); const o = {}; if (m) { for (const x of m[1].trim().split(/\s+/)) { const [k, v] = x.split('='); o[k] = v; } o.total = m[2]; } return o; };
  const nat = kv(fs.readFileSync(process.env.NATIVE_RB, 'utf8')), ink = kv(rb);
  const r = (k) => { const a = parseFloat(ink[k]), b = parseFloat(nat[k]); return `${k} ${ink[k] ?? '-'}/${nat[k] ?? '-'}${a > 0 && b > 0 ? ' = ' + (a / b).toFixed(1) + 'x' : ''}`; };
  norm = `BENCH-NORM [${TAG}] InkShell/native ms per step (same runner, native = Alpine container; smaller ratio is better): ` + ['extract', 'explore', 'edit', 'git', 'build', 'logs', 'python', 'sqlite', 'backup', 'script', 'total'].map(r).join('; ');
}
say(sum + (norm ? '\n' + norm : ''));
if (process.env.GITHUB_STEP_SUMMARY && norm) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, norm + '\n');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum + '\n');
srv.close();
process.exit(bad ? 1 : 0);
