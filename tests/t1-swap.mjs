import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const { webkit } = await import(process.env.PW || 'playwright');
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
}).listen(8131);
const BASE = 'http://localhost:8131/index.html';
// Item T1 (measure + prototype, [CI-WebKit]): can disk swap grow to GBs in WebKit without the page PSS growing?
//   A. current path: the S2 swap file on /data (IndexedDB data disk, ~1 GB file), program touches 1024 MB;
//   B. prototype: ?swapdev=6144 = a 6 GB swap disk in OPFS with no buffer allocated per request (swapdisk.js),
//      program touches 3072 MB. Guest RAM 512 MB (?mem=512) in both.
// Each: rc, time, pages swapped out/in (/proc/vmstat), PSS before / peak (all browser processes, 2 s samples),
// PSS growth per GB swapped out, swap throughput MB/s. Exit 1 when B does not finish with rc 0.
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
function pss() {
  let t = 0;
  try {
    for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[2]) || /\bnode\b|bwrap|xdg-dbus|Xvfb/.test(m[2])) continue;
      try { t += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1] / 1024; } catch (e) {}
    }
  } catch (e) {}
  return Math.round(t);
}
const PY = (mb) => [
  'import mmap,time,sys',
  `n=${mb}<<20`,
  't=time.time()',
  'm=mmap.mmap(-1,n)',
  'for i in range(0,n,4096): m[i]=1',
  's=0',
  'for i in range(0,n,1<<20): s+=m[i]',
  'print("T1R touched",n>>20,"MB in",round(time.time()-t,1),"s, check",s==(n>>20))',
];
// one browser per phase, persistent profile (OPFS needs one), closed after the phase so its memory does not count in the next
const os = await import('node:os');
const launch = async () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1-')); return (WK ? webkit : (await import(process.env.PW || 'playwright')).chromium).launchPersistentContext(dir, { viewport: { width: 1400, height: 900 } }); };
let ver = '?';
const res = {}; let err = '';
async function phase(key, query, mb, setup, cap) {
  const r = (res[key] = { query, mb });
  const ctx = await launch();
  ver = ctx.browser() ? ctx.browser().version() : (WK ? 'webkit' : 'chromium');
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
  let seq = 0;
  const sh = async (cmd, ms = 60000) => {
    const id = ++seq; await p.evaluate(() => term.clear());
    await p.evaluate((t) => send(t), `${cmd}; echo T1E${id}$((1+1))\r`);
    const s = await until(new RegExp(`^T1E${id}2\\s*$`, 'm'), ms);
    return s == null ? '' : s.slice(0, s.search(new RegExp(`^T1E${id}2`, 'm'))).replace(/\s+/g, ' ');
  };
  const val = (s, k) => { const m = new RegExp(k + '=(\\d+)').exec(s); return m ? +m[1] : null; };
  try {
    const t0 = Date.now();
    await p.goto(BASE + '?engine=unkernel&mem=512&' + query);
    await p.evaluate(() => { if (!w) $('start').click(); });
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error(key + ': no prompt');
    r.boot = Date.now() - t0;
    say(`[${TAG}] ${key}: booted in ${r.boot} ms`);
    r.attach = await p.evaluate(() => window.__swapdiskErr || (window.__swapdisk ? 'attached' : '-'));
    r.setup = await setup(sh);
    const sw = await sh('echo ST=$(awk \'/^SwapTotal/ {print $2}\' /proc/meminfo) MT=$(awk \'/^MemTotal/ {print $2}\' /proc/meminfo)');
    r.swapMB = Math.round((val(sw, 'ST') || 0) / 1024); r.ramMB = Math.round((val(sw, 'MT') || 0) / 1024);
    await sh("printf '%s\\n' " + PY(mb).map((l) => "'" + l + "'").join(' ') + ' > /tmp/t.py; echo wrote', 30000);
    // python3 (native aarch64)
    // (the boot's own apk run can hold the database lock for a while: retry every 10 s, 3 min at most)
    r.apk = (await sh('for i in $(seq 1 18); do apk add --native python3 > /tmp/apk.log 2>&1 && break; sleep 10; done; tail -n 1 /tmp/apk.log; echo PY=$(command -v python3 >/dev/null && echo 1 || echo 0)', 600000)).slice(-160);
    if (!/PY=1/.test(r.apk)) throw new Error(key + ': python3 not installed: ' + r.apk);
    const v0 = await sh('echo PO=$(awk \'/^pswpout/ {print $2}\' /proc/vmstat) PI=$(awk \'/^pswpin/ {print $2}\' /proc/vmstat)');
    await p.waitForTimeout(3000);
    r.pss0 = pss();
    await p.evaluate(() => term.clear());
    await p.evaluate((t) => send(t), `( timeout ${Math.round(cap / 1000)} python3 /tmp/t.py > /tmp/t.out 2>&1; echo "T1D|$?|" ) & echo started\r`);
    const t1 = Date.now(); let peak = r.pss0, done = null;
    for (;;) {
      const m = /T1D\|(\d+)\|/.exec(await text());
      peak = Math.max(peak, pss());
      if (m) { done = +m[1]; break; }
      if (Date.now() - t1 > cap + 60000) break;
      await p.waitForTimeout(2000);
    }
    r.ms = Date.now() - t1; r.rc = done; r.peak = peak;
    const out = await sh('echo OK=$(grep -c "check True" /tmp/t.out) PO=$(awk \'/^pswpout/ {print $2}\' /proc/vmstat) PI=$(awk \'/^pswpin/ {print $2}\' /proc/vmstat); tail -c 300 /tmp/t.out', 60000);
    r.out = out.slice(-200);
    r.ok = done === 0 && val(out, 'OK') === 1;
    r.outMB = Math.round(((val(out, 'PO') || 0) - (val(v0, 'PO') || 0)) * 4 / 1024);
    r.inMB = Math.round(((val(out, 'PI') || 0) - (val(v0, 'PI') || 0)) * 4 / 1024);
    r.perGB = r.outMB > 0 ? Math.round((r.peak - r.pss0) / (r.outMB / 1024)) : null;
    r.mbs = r.ms > 0 ? Math.round((r.outMB + r.inMB) / (r.ms / 1000)) : null;
    r.dev = await p.evaluate(() => (window.__swapdisk ? JSON.stringify({ ...window.__swapdisk.stats, ms: Math.round(window.__swapdisk.stats.ms) }) : '-'));
    say(`[${TAG}] ${key}: ${JSON.stringify(r)}`);
  } catch (e) { err += key + ': ' + String(e && e.message || e) + '; '; say('ERROR ' + key + ' ' + (e && e.stack || e)); }
  await ctx.close().catch(() => {});
}

// A. current path: S2's boot swap file on /data (?swap=1)
await phase('A file swap on /data (IndexedDB)', 'swap=1', 1024, async (sh) => {
  let st = '';
  for (let i = 0; i < 40 && !/swap on|no swap/.test(st); i++) { st = await sh('cat /run/inksoc-swap 2>/dev/null; echo .'); if (!/swap on|no swap/.test(st)) await new Promise((r) => setTimeout(r, 3000)); }
  return (/swap on[^)]*\)/.exec(st) || /no swap[^.]*/.exec(st) || ['?'])[0];
}, 900000);
// B. prototype: OPFS swap disk without per-request buffers
await phase('B OPFS swap disk (prototype)', 'swap=0&swapdev=6144', 3072, async (sh) => {
  return (await sh('d=$(for b in /sys/block/wd*; do [ "$(cat $b/size)" = 12582912 ] && basename $b; done | tail -n 1); echo DEV=$d; [ -n "$d" ] && ! grep -q "^/dev/$d " /proc/mounts && sudo -n sh -c "mkswap /dev/$d >/dev/null 2>&1 && swapon /dev/$d && echo 1 > /proc/sys/vm/overcommit_memory && echo 1 > /proc/sys/vm/swappiness && echo SWAPON=1"', 120000)).match(/DEV=\S*|SWAPON=1/g)?.join(' ') || '?';
}, 1500000);

const f = (r) => r ? `rc ${r.rc} ${r.ok ? 'OK' : 'FAIL'}, ${r.mb} MB touched in ${Math.round((r.ms || 0) / 1000)} s, guest RAM ${r.ramMB} MB, swap ${r.swapMB} MB (${r.setup}), out ${r.outMB} MB / in ${r.inMB} MB, ${r.mbs} MB/s, PSS ${r.pss0} -> peak ${r.peak} MB, +${r.perGB} MB per GB swapped out` : 'not run';
const A = res['A file swap on /data (IndexedDB)'], B = res['B OPFS swap disk (prototype)'];
const sum = [
  `[${TAG}] ${B && B.ok ? 'OK' : 'FAIL'} T1 swap without per-request buffers (${ver})`,
  `[${TAG}] A current (file on /data): ${f(A)}`,
  `[${TAG}] B prototype (OPFS disk): ${f(B)}`,
  `[${TAG}] B swap disk: ${B ? B.attach : '-'}; host stats ${B ? B.dev : '-'}; apk: ${B ? String(B.apk).slice(-90) : '-'}`,
  `[${TAG}] B peak PSS < 1000 MB: ${B && B.peak < 1000 ? 'yes' : 'no'} (${B ? B.peak : '-'} MB)`,
  ...(err ? [`[${TAG}] ERROR: ${err.slice(0, 300)}`] : []),
].join('\n');
fs.writeFileSync('t1-summary.txt', sum + '\n');
say('=== SUMMARY ===\n' + sum);
srv.close();
process.exit(B && B.ok ? 0 : 1);
