// Item DATA-WRITES (owner 16/12: "testar todos" the settings that came in by default, never measured): how many MB the
// /data disk (wdb, OPFS) writes and how long it takes for the same work, by ext4 journal commit interval (DW_COMMIT seconds,
// remount; the engine boots /data with commit=1, the Linux default is 5), and FILE-RA: reading a 100 MB file back from /data
// after drop_caches with read_ahead_kb 128 (kernel default) / 512 / 1024.
//   W1 one 100 MB file (dd bs=1M) + sync   W2 copy of /usr (many small files) + sync
//   W3 a trickle: 100 lines appended every 0.2 s (a log, an editor saving)   W4 rm -rf of all of it + sync
// MB written = sectors written of /sys/block/wdb/stat. Less written and less time = better.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const S3MEM = process.env.S3_MEM || '320'; // items F4, H5: WebKit default guest RAM
const pw = await import(process.env.PW || 'playwright');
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
}).listen(8133);
const BASE = 'http://localhost:8133/index.html';
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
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

// a persistent profile (OPFS needs one in Playwright WebKit)
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'dw-')), { viewport: { width: 1400, height: 900 } });
const ver = ctx.browser() ? ctx.browser().version() : (WK ? 'webkit' : 'chromium');
const p = ctx.pages()[0] || await ctx.newPage();
p.on('pageerror', (e) => say('[page error] ' + e.message));
p.on('crash', () => say('[page crash]'));
p.on('worker', (wk) => say('[worker] ' + wk.url().slice(0, 80)));
p.on('console', (m) => { const t = m.text(); if (/\[host\]|inksoc-uk-setup|swap/i.test(t)) say('[console] ' + t.slice(0, 300)); });
const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
let seq = 0;
const sh = async (cmd, ms = 60000) => {
  const id = ++seq; await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `${cmd}; echo DWE${id}$((1+1))\r`);
  const s = await until(new RegExp(`^DWE${id}2\\s*$`, 'm'), ms);
  return s == null ? '' : s.slice(0, s.search(new RegExp(`^DWE${id}2`, 'm'))).replace(/\s+/g, ' ');
};
let err = '';
const dog = setTimeout(() => { err += 'watchdog; '; finish(); }, 40 * 60000);
const C = process.env.DW_COMMIT || '1';
const lines = [];
const W = (name, work) => `a=$(awk '{print $7}' /sys/block/wdb/stat); s=$(cut -d' ' -f1 /proc/uptime); ${work}; sync; e=$(cut -d' ' -f1 /proc/uptime); b=$(awk '{print $7}' /sys/block/wdb/stat); echo "RES ${name} $(( (b-a)/2 )) KB written in $(awk -v a=$s -v b=$e 'BEGIN{printf "%.2f",b-a}') s"`;
const res = (s) => { const m = /RES (\S+ \d+ KB written in [\d.]+ s)/.exec(s); return m ? m[1] : 'FAIL ' + s.slice(-160); };
let boot = 0;
try {
  const t0 = Date.now();
  await lim(p.goto(BASE + '?engine=unkernel&mem=320'), 60000, 'load');
  await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  boot = Date.now() - t0;
  await p.waitForTimeout(15000); // first-boot helpers (mawk, catalog) settle before counting writes
  const mo = await sh(`mount -o remount,commit=${C} /data; echo MO=$(grep ' /data ' /proc/mounts)`);
  lines.push(`mount: ${mo.replace(/^[\s\S]*MO=/, '').trim()}`);
  await sh('rm -rf /root/dwt; mkdir -p /root/dwt; sync; sleep 3');
  for (const [n, w, ms] of [['W1 big-file', 'dd if=/dev/zero of=/root/dwt/big bs=1M count=100 2>/dev/null', 300000], ['W2 copy-/usr', 'cp -a /usr /root/dwt/usr', 600000], ['W3 trickle', 'i=0; while [ $i -lt 100 ]; do echo line$i >> /root/dwt/log; i=$((i+1)); sleep 0.2; done', 300000]]) {
    const r = res(await sh(W(n, w), ms)); lines.push(r); say(r);
  }
  lines.push('usr copy: ' + (await sh('echo F=$(find /root/dwt/usr | wc -l) files, $(du -sm /root/dwt/usr | cut -f1) MB')).replace(/^[\s\S]*F=/, '').trim());
  const ra = [];
  for (const k of [128, 512, 1024, 128, 512, 1024]) {
    const s = await sh(`echo ${k} > /sys/block/wdb/queue/read_ahead_kb; sync; echo 3 > /proc/sys/vm/drop_caches; s=$(cut -d' ' -f1 /proc/uptime); cat /root/dwt/big > /dev/null; e=$(cut -d' ' -f1 /proc/uptime); echo RA=$(awk -v a=$s -v b=$e 'BEGIN{printf "%.2f",b-a}')`, 300000);
    ra.push(`${k}KB ${(/RA=([\d.]+)/.exec(s) || [0, '?'])[1]} s`);
  }
  await sh('echo 128 > /sys/block/wdb/queue/read_ahead_kb');
  lines.push('FILE-RA read 100 MB after drop_caches: ' + ra.join(', '));
  const r4 = res(await sh(W('W4 rm-all', 'rm -rf /root/dwt'), 300000)); lines.push(r4);
} catch (e) { err += String(e && e.message || e).slice(0, 200) + '; '; }
finish();
function finish() {
  clearTimeout(dog);
  const ok = !err && lines.filter((l) => /^W\d .* KB written/.test(l)).length === 4;
  const sum = [`[${TAG}] ${ok ? 'OK' : 'FAIL'} DATA-WRITES commit=${C}, guest RAM 320 MB; boot ${boot} ms`, ...lines.map((l) => `[${TAG}] ${l}`), ...(err ? [`[${TAG}] ERROR: ${err}`] : [])].join('\n');
  fs.writeFileSync('dw-summary.txt', sum + '\n');
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(ok ? 0 : 1);
}
