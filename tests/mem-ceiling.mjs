// item MEM-CEILING (owner 19/12: "Linux with a big RAM, e.g. 1 GB, and Safari never above ~1.2 GB, running without stopping"):
// does the page's memory stop at guest RAM + a fixed overhead, or keep growing with work? Serves the page with the same
// cross-origin isolation headers as the live site (COI=1, default; COI=0 = the service-worker path), boots with ?mem=MEM,
// then repeats LAPS laps of work (no network): write a file into ~, sha256sum it with busybox and with the default
// (WebAssembly) one, memtest ~90% of the RAM, delete the file. Samples the WebKit web process PSS every 500 ms.
// overhead = PSS - guest RAM (MEM: memtest touches all of it, and WebAssembly memory never shrinks). Smaller is better.
// usage: BROWSER=webkit MEM=1024 LAPS=4 node tests/mem-ceiling.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
let MEM = +(process.env.MEM ?? 1024); const DEVICE = process.env.DEVICE || ''; const WANT = +(process.env.WANT || 0); const LAPS = +(process.env.LAPS || 4), FILE_MB = +(process.env.FILE_MB || 200), COI = process.env.COI !== '0';
let MT = Math.round(MEM * 0.9) + 'M'; const Q = process.env.Q ?? 'net=0';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const ISO = COI ? { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin' } : {};
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404, ISO); res.end(); return; }
  const size = fs.statSync(p).size, h = { ...ISO, 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8141);

function webPss() {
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
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'memceil-')), DEVICE ? { ...pw.devices[DEVICE] } : { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms = 60000) {
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo MX${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`MX${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  const i = out.indexOf(`MX${k}-2E`);
  return { out: (i < 0 ? out : out.slice(0, i)).trim(), done: i >= 0, s: ((Date.now() - t0) / 1000).toFixed(1) };
}
const lines = [], laps = []; let err = '', blank = 0, fresh = 0, iso = null;
const say = (s) => { console.log(s); lines.push(s); };
try {
  await p.goto(`http://localhost:8141/tests/compat/compat.sh`).catch(() => {}); // any light same-origin page: the browser floor
  await p.waitForTimeout(5000); blank = webPss();
  await p.goto(`http://localhost:8141/index.html?engine=unkernel${MEM ? '&mem=' + MEM : ''}&${Q}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(10000);
  iso = await p.evaluate(() => self.crossOriginIsolated === true);
  fresh = webPss();
  const g = await run('free -m | sed -n 2p', 30000);
  say(`floor (light page) ${blank} MB; fresh boot ${fresh} MB; isolated ${iso}; device ${DEVICE || 'desktop'}; guest: ${g.out.split('\n').pop()}`);
  if (!MEM) { // RAM-BIG: the page picks the default; read what the guest got
    const tot = +((/Mem:\s+(\d+)/.exec(g.out) || [])[1] || 0); MEM = tot; MT = Math.round(tot * 0.9) + 'M';
    // CORES-DEFAULT: every CPU past the first takes ~15 MB of the guest's RAM for itself (kwemu's state and per-CPU memory;
    // 320 MB at 4 CPUs showed 276 MB total [CI-WebKit]), so the wanted total is lowered by that
    const pres = (await run('echo NP=$(cat /sys/devices/system/cpu/present)', 30000)).out; // "0" or "0-3"
    const np = 1 + +((/NP=(?:\d+-)?(\d+)/.exec(pres) || [])[1] || 0);
    const want = WANT ? WANT - 15 * (np - 1) : 0, okRam = want ? Math.abs(tot - want) <= want * 0.06 : true;
    say(`${okRam ? 'OK  ' : 'FAIL'} default guest RAM ${tot} MB (want ~${want || 'any'}, ${np} CPUs)`);
    if (!okRam) throw new Error('default RAM ' + tot + ' not ~' + want);
  }
  for (let L = 1; L <= LAPS; L++) {
    peak = 0; const t0 = Date.now(), parts = [];
    for (const [name, cmd, sec] of [
      ['write', `dd if=/dev/urandom of=$HOME/mx.bin bs=1M count=${FILE_MB} 2>&1 | tail -n 1 | cut -d, -f3`, 600],
      ['busybox sha', 'busybox sha256sum $HOME/mx.bin | cut -c1-12', 600],
      ['wasm sha', 'sha256sum $HOME/mx.bin | cut -c1-12', 600],
      ['memtest', `memtest ${MT} 2>&1 | tail -n 1 | cut -c1-90`, 1200],
      ['rm', 'rm -f $HOME/mx.bin; sync', 120],
    ]) {
      const r = await run(cmd, sec * 1000); const pss = webPss();
      parts.push(`${name} ${r.s}s ${pss}MB${r.done ? '' : ' NOT-FINISHED'}`);
      if (!r.done) throw new Error(`lap ${L} ${name} did not finish: ${r.out.slice(-200)}`);
    }
    await p.waitForTimeout(20000);
    const settled = webPss();
    laps.push({ L, peak, settled, s: Math.round((Date.now() - t0) / 1000) });
    say(`lap ${L}: peak ${peak} MB (overhead ${peak - MEM}), 20 s after ${settled} MB (overhead ${settled - MEM}), ${laps.at(-1).s} s | ${parts.join(' | ')}`);
  }
} catch (e) { err = String(e && e.stack || e).slice(0, 400); }
clearInterval(sampler);
const pk = laps.map((l) => l.peak), st = laps.map((l) => l.settled);
const grow = laps.length >= 2 ? st.at(-1) - st[0] : NaN;
const ok = !err && laps.length === LAPS;
const sum = ['=== SUMMARY ===', `${TAG} MEM-CEILING: guest RAM ${MEM} MB, ${LAPS} laps of work, ${COI ? 'cross-origin isolated (as the live site)' : 'NOT isolated (service-worker path)'}; web process PSS in MB, smaller is better`, ...lines,
  `peaks ${pk.join(' / ')} MB, max overhead over guest RAM ${pk.length ? Math.max(...pk) - MEM : '?'} MB; settled ${st.join(' / ')} MB; growth lap 1 -> last ${grow} MB (~0 = bounded)`,
  `RESULT ${ok ? 'OK (measure)' : 'FAIL'}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(ok ? 0 : 1);
