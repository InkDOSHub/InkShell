// S1/S2 (swap back, safe on iOS): with the kernel rebuilt with CONFIG_SWAP=y (item S2, vendor/unkernel/KERNEL), the page's
// boot makes a swap file on the persistent data disk (inksoc-uk-setup) and sets vm.overcommit_memory=1. Proof:
//   1. probe: /run/inksoc-swap, /proc/swaps, /proc/meminfo Swap*, overcommit, kernel;
//   2. native python3 (apk add --native): touch MemTotal+256 MB of an anonymous mmap and map 5 GB virtual (touch 1 page per GB);
//      time, exit code, Swap* from /proc/meminfo, peak PSS of the browser (all processes, 2 s samples).
// Exit 1 when the page does not boot or the proof fails (no swap, SwapTotal 0, or the program does not finish with rc 0).
// One browser per run (BROWSER=webkit, else Chromium; PW = path of the playwright package). WebKit on Linux is not iPad Safari.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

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
}).listen(8131);
const BASE = 'http://localhost:8131/index.html';
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// PSS of all browser processes (MB), as tests/m10-memory-parts.mjs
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

const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
say(TAG + ' ' + ver);
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => say('[page error] ' + e.message));
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
const send = (t) => p.evaluate((t) => send(t), t);
let seq = 0;
async function sh(cmd, cap = 60000) {
  const id = ++seq;
  await p.evaluate(() => term.clear());
  await send(`${cmd}; echo S1E${id}$((1+1))\r`);
  const s = await until(new RegExp(`^S1E${id}2\\s*$`, 'm'), cap);
  return s == null ? null : s.slice(0, s.search(new RegExp(`^S1E${id}2`, 'm')));
}
const rows = [], ok = {}; let err = '';
const rec = (k, v) => { rows.push([k, v]); say(`[${TAG}] ${k}: ${v}`); };
const clean = (s) => (s || 'TIMEOUT').split('\n').map((x) => x.trim()).filter((x) => x && !/^\S*\s?[$#⇒]\s*$/.test(x) && !/^[\w@~/.:-]*\s?[$#⇒] /.test(x)).join(' / ');

// python program: touch MemTotal+256 MB, then 5 GB of virtual memory with one page per GB
const PY = [
  'import mmap,time,sys',
  'mt=int([l for l in open("/proc/meminfo") if l.startswith("MemTotal")][0].split()[1])>>10',
  'n=(mt+256)<<20',
  't=time.time()',
  'm=mmap.mmap(-1,n)',
  'for i in range(0,n,4096): m[i]=1',
  'print("S1R touched",n>>20,"MB (MemTotal",mt,"MB) in",round(time.time()-t,1),"s")',
  'print("S1R meminfo"," ".join(l.split()[0]+l.split()[1] for l in open("/proc/meminfo") if l.startswith(("Swap","MemFree","MemAvail"))))',
  'v=5<<30',
  'b=mmap.mmap(-1,v)',
  'for i in range(0,v,1<<30): b[i]=7',
  'print("S1R virtual 5 GB mapped and touched, one page per GB")',
];
async function hog(label, cap) {
  const id = ++seq;
  await p.evaluate(() => term.clear());
  await send(`( timeout ${Math.round(cap / 1000)} python3 /tmp/h.py > /tmp/h.out 2>&1; echo "S1D|${label}|$?|$(tr '\\n' ' ' < /tmp/h.out)" ) & echo S1B${id}\r`);
  const t0 = Date.now(); let peak = pss(), s = '';
  for (;;) {
    s = await text();
    const m = new RegExp(`S1D\\|${label}\\|(\\d+)\\|(.*)$`, 'm').exec(s);
    if (m) return { done: true, rc: +m[1], out: m[2].trim(), ms: Date.now() - t0, peak: Math.max(peak, pss()) };
    if (Date.now() - t0 > cap + 60000) return { done: false, rc: -1, out: 'no answer (guest hung?)', ms: Date.now() - t0, peak };
    peak = Math.max(peak, pss());
    await p.waitForTimeout(2000);
  }
}

try {
  const t0 = Date.now();
  await p.goto(BASE + '?engine=unkernel&swap=1'); // swap is off by default in WebKit (item S2): ask for it
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  rec('boot', (Date.now() - t0) + ' ms, PSS ' + pss() + ' MB');
  // the boot swap file is made in the background: wait for its status line
  let st = '';
  for (let i = 0; i < 60 && !/swap on|no swap/.test(st); i++) { st = clean(await sh('cat /run/inksoc-swap 2>/dev/null; echo .', 30000)); if (!/swap on|no swap/.test(st)) await p.waitForTimeout(5000); }
  rec('boot swap file', st + ` (${Date.now() - t0} ms after load)`);
  rec('probe /proc/swaps', clean(await sh('cat /proc/swaps; echo done')));
  const swp = clean(await sh('grep -i swap /proc/meminfo; echo overcommit=$(cat /proc/sys/vm/overcommit_memory)'));
  rec('probe meminfo Swap', swp);
  rec('probe kernel', clean(await sh('uname -a; free -m | head -3; mount | grep -E " /data " ; df -m /data | tail -1')));
  ok.swap = /swap on/.test(st) && +((/SwapTotal:\s*(\d+)/.exec(swp) || [0, 0])[1]) > 0;
  rec('PSS after swap on', pss() + ' MB');
  // the memory program
  await sh("printf '%s\\n' " + PY.map((l) => "'" + l + "'").join(' ') + ' > /tmp/h.py; echo wrote', 30000);
  const t2 = Date.now();
  const ins = await sh('apk add --native python3 2>&1 | tail -n 2; command -v python3', 600000);
  rec('apk add --native python3', clean(ins) + ` (${Date.now() - t2} ms)`);
  const a = await hog('swap', 900000);
  rec('hog WITH swap', `${a.done ? 'rc ' + a.rc : 'HUNG'} in ${a.ms} ms, peak PSS ${a.peak} MB: ${a.out}`);
  rec('after hog', clean(await sh('cat /proc/swaps; free -m | head -3; dmesg 2>/dev/null | grep -iE "oom|out of memory|killed process" | tail -n 3; echo done', 60000)));
  // markers whose values differ from the echoed command (a wrapped command line keeps no prompt, so clean() keeps it)
  const hv = clean(await sh('echo HV=$(grep -c "virtual 5 GB mapped" /tmp/h.out) SW=$(cat /proc/sys/vm/swappiness)', 30000));
  rec('5 GB virtual line in the output, swappiness', hv);
  ok.hog = a.done && a.rc === 0 && /HV=1\b/.test(hv);
  ok.peak = a.peak;
} catch (e) { err = String(e && e.stack || e); say('ERROR ' + err); }
await browser.close().catch(() => {});

// detail table to the log; the short summary (owner rule 1/12) to s2-summary-<browser>.txt, printed + $GITHUB_STEP_SUMMARY by the workflow
say(['', `### swap on the unkernel guest [${TAG} ${ver}]`, ...rows.map(([k, v]) => `${k}: ${v}`)].join('\n'));
const get = (k) => String((rows.find((r) => r[0] === k) || [0, '-'])[1]).slice(0, 160);
const sum = [
  `[${TAG}] ${ok.swap && ok.hog ? 'OK' : 'FAIL'} swap proof (${ver})`,
  `[${TAG}] boot: ${get('boot')}`,
  `[${TAG}] ${ok.swap ? 'OK' : 'FAIL'} swap: ${get('boot swap file')}; ${get('probe meminfo Swap')}; PSS after swap on ${get('PSS after swap on')}`,
  `[${TAG}] ${ok.hog ? 'OK' : 'FAIL'} MemTotal+256 MB touched + 5 GB virtual map (rc 0, line found): ${get('hog WITH swap')}`,
  `[${TAG}] peak PSS during the program: ${ok.peak ?? '-'} MB`,
  ...(err ? [`[${TAG}] ERROR: ${err.split('\n')[0].slice(0, 200)}`] : []),
].join('\n');
fs.writeFileSync(`s2-summary-${WK ? 'webkit' : 'chromium'}.txt`, sum + '\n');
say('=== SUMMARY ===\n' + sum);
srv.close();
process.exit(ok.swap && ok.hog ? 0 : 1);
