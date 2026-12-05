// Item STAB-SPEED (owner 5/12: stabilization, "evaluate the speed"): the current engine (unkernel in the real page, WebKit)
// vs native busybox on the same CI runner, same commands. One browser, one rep (measurement item, proportional).
// Guest: the page with ?net=0, commands typed into the terminal, timed by the page between screen markers (the guest clock
// read 0 for every command in round 1).
// Native: the same command lines under busybox sh on the runner. Boot to prompt timed from the page load.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8170;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const NOW = 'now(){ d=$(date +%s%N); case $d in *N*) awk \'{printf "%d", $1*1000}\' /proc/uptime;; *) echo $((d/1000000));; esac; }';
// [name, command] ($D = a work dir on the disk: ~ in the guest, a temp dir natively)
const WORK = [
  ['shell loop 10k', 'i=0; while [ $i -lt 10000 ]; do i=$((i+1)); done'],
  ['spawn 200x true', 'for i in $(seq 200); do /bin/true; done'],
  ['seq+sort 100k lines', 'seq 100000 | sort -r > /dev/null'],
  ['awk loop 1M', "awk 'BEGIN{for(i=0;i<1000000;i++)s+=i}'"],
  ['write 100 MB zeros', 'dd if=/dev/zero of=$D/z bs=1M count=100 2>/dev/null; sync'],
  ['urandom 100 MB to file', 'head -c 104857600 /dev/urandom > $D/r; sync'],
  ['sha256sum 100 MB', 'sha256sum $D/r > /dev/null'],
  ['gzip -1 100 MB random', 'gzip -1 -c $D/r > /dev/null'],
  ['gzip 100 MB zeros', 'gzip -c $D/z > /dev/null'],
  ['cp 100 MB', 'cp $D/r $D/r2; sync'],
  ['rm 3 files', 'rm -f $D/r $D/r2 $D/z; sync'],
];
const line = (n, c) => `a=$(now); ${c}; b=$(now); echo "R_${n.replace(/\W+/g, '_')}=$((b-a))"`;
const out = [];
const done = (lines) => { const s = ['=== SUMMARY ===', ...lines].join('\n'); say(s); fs.writeFileSync('stab-speed-summary.txt', s + '\n'); };

// native: busybox sh on the runner
const native = {};
let nativeNote = 'busybox';
try {
  const D = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-'));
  const bb = (() => { try { return execSync('command -v busybox', { encoding: 'utf8', shell: '/bin/bash' }).trim(); } catch (e) { return ''; } })();
  if (!bb) nativeNote = 'GNU tools (no busybox)';
  const sh = bb ? `${bb} sh` : 'sh';
  const prefix = bb ? `export PATH=/tmp/bbin:$PATH; mkdir -p /tmp/bbin; for a in awk sort seq head dd sha256sum gzip cp rm true sync date; do ln -sf ${bb} /tmp/bbin/$a; done; ` : '';
  const script = prefix + `D=${D}; ${NOW}; ` + WORK.map(([n, c]) => line(n, c.replace('/bin/true', 'true'))).join('; ');
  const o = execSync(`${sh} -c '${script.replace(/'/g, "'\\''")}'`, { encoding: 'utf8', timeout: 600000 });
  for (const m of o.matchAll(/R_(\w+)=(\d+)/g)) native[m[1]] = +m[2];
} catch (e) { out.push('FAIL native run: ' + String(e.message || e).slice(0, 120)); }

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

let ctx = null, ok = false; const guest = {}, gclock = {}; let bootMs = null;
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-p-')), { viewport: { width: 1200, height: 800 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
  const t0 = Date.now();
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000)) throw new Error('no prompt');
  bootMs = Date.now() - t0;
  await p.waitForTimeout(5000);
  const sh = async (cmd, id, ms) => { await p.evaluate(() => term.clear()); await p.waitForTimeout(500); await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`); const s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms); if (!s) throw new Error(id + ': no end'); return s; };
  await sh(`D=~; ${NOW}`, 'n0', 30000);
  let k = 0;
  // round 1: every guest-side timing read 0 ms (the guest clock, date and /proc/uptime, did not advance while a command ran):
  // the guest time is taken by the page instead, from the start marker to the end marker on the screen (50 ms polling)
  const at = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return Date.now(); if (Date.now() - t0 > ms) return null; await p.waitForTimeout(50); } };
  for (const [n, c] of WORK) {
    const id = 'w' + (++k), key = n.replace(/\W+/g, '_');
    await p.evaluate(() => term.clear()); await p.waitForTimeout(500);
    await p.evaluate((t) => send(t), `echo ${id}""-S; ${line(n, c)}; echo ${id}""-E\r`);
    const a = await at(new RegExp('(?:^|\\n)' + id + '-S\\s*\\n'), 60000), b = a && await at(new RegExp('(?:^|\\n)' + id + '-E\\s*\\n'), 300000);
    const m = [...(await text()).matchAll(new RegExp('R_' + key + '=(\\d+)', 'g'))];
    guest[key] = a && b ? b - a : null; gclock[key] = m.length ? +m[m.length - 1][1] : null;
    say(`[${TAG}] ${n}: guest ${guest[key]} ms (guest clock says ${gclock[key]}), native ${native[key]} ms`);
  }
  ok = WORK.every(([n]) => guest[n.replace(/\W+/g, '_')] != null);
  out.push(`guest clock during the runs: ${Object.values(gclock).join('/')} ms (0 = frozen clock; times below are from the page, +-60 ms)`);
} catch (e) { out.push('FAIL ' + (e && e.message || e)); }
if (ctx) await ctx.close().catch(() => {});
srv.close();
out.push(`boot to prompt: ${bootMs == null ? '?' : (bootMs / 1000).toFixed(1) + ' s'} [${TAG}]; native = ${nativeNote} on the same runner`);
for (const [n] of WORK) {
  const k = n.replace(/\W+/g, '_'), g = guest[k], v = native[k];
  out.push(`${g != null ? 'OK  ' : 'FAIL'} ${n}: ${g ?? '?'} ms vs native ${v ?? '?'} ms${g != null && v ? ' = ' + (g / Math.max(v, 1)).toFixed(1) + 'x' : ''}`);
}
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'} (measurement)`);
done(out);
process.exit(ok ? 0 : 1);
