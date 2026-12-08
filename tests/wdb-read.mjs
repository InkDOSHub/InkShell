// Item WDB-READ (measure only): owner iPhone 7/12 printed "I/O error, dev wdb, sector 2076928 op 0x0:(READ) ... phys_seg 29" (offset
// ~1 GiB of the /data disk) after memtest 1G. Code finding (see ROADMAP): the SDK's OPFS disk keeps 8 MiB extent files and at most
// 128 open (maxOpen); a read of an extent that is not open re-opens its file asynchronously. Past ~1 GiB of touched disk the LRU starts
// evicting (close) and re-opening sync access handles. This test makes >128 extents present on the /data disk (a marker 8 bytes
// 1 MiB into each of 139 extents written raw to the block device, so ~140 MB of quota, not 1.2 GB), then reads them back
// (buffered, after drop_caches): sequentially, in random order, 1 MiB x 16 blocks across 1 GiB, and while memtest runs in the
// background (swap disk wdc also in OPFS). Counts bad markers and "I/O error" lines in dmesg. Also records whether kernel
// messages land in the terminal (echo to /dev/kmsg). [CI-WebKit]. Harness copied from tests/disk1-opfs.mjs.
// Item WDB-RETRY: before 4 of the phases a fault is injected (BroadcastChannel 'uk-opfs-fail' = N: the next N extent opens throw a
// DOMException; the patched SDK disk, tools/patch-unkernel-opfs.mjs, retries 3x with LRU handle shedding). Checks: reads still succeed,
// markers intact, no 'I/O error' in dmesg, the cause line '[host] wdb: open retry ...' reached the console, no 'giving up'.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const S3MEM = process.env.S3_MEM || '256'; // item F4: WebKit default guest RAM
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
}).listen(8132);
const BASE = 'http://localhost:8132/index.html';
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
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'd1-')), { viewport: { width: 1400, height: 900 } });
const ver = ctx.browser() ? ctx.browser().version() : (WK ? 'webkit' : 'chromium');
const p = ctx.pages()[0] || await ctx.newPage();
p.on('pageerror', (e) => say('[page error] ' + e.message));
p.on('crash', () => { err += 'page crashed; '; say('[page crash]'); });
p.on('worker', (wk) => say('[worker] ' + wk.url().slice(0, 80)));
const retryLines = [];
p.on('console', (m) => { const t = m.text(); if (/open retry/.test(t)) retryLines.push(t); if (/\[host\]|inksoc-uk-setup|swap/i.test(t)) say('[console] ' + t.slice(0, 300)); });
const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
let seq = 0;
const sh = async (cmd, ms = 60000) => {
  const id = ++seq; await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `${cmd}; echo WDE${id}$((1+1))\r`);
  const s = await until(new RegExp(`^WDE${id}2\\s*$`, 'm'), ms);
  return s == null ? '' : s.slice(0, s.search(new RegExp(`^WDE${id}2`, 'm'))).replace(/\s+/g, ' ');
};
const val = (s, k) => { const m = new RegExp(k + '=(\\d+)').exec(s); return m ? +m[1] : null; };

const inject = (n) => p.evaluate((k) => { const c = new BroadcastChannel('uk-opfs-fail'); c.postMessage(k); setTimeout(() => c.close(), 500); }, n).then(() => p.waitForTimeout(300));
let err = '';
const dog = setTimeout(() => { err += 'watchdog: no end after 40 min; '; say('WATCHDOG'); finish(); }, 40 * 60000);
// guest script (base64 in chunks: a terminal line is at most ~4000 chars)
const GUEST = String.raw`
D=$(awk '$2=="/data"{print $1}' /proc/mounts)
EO=1048576
off() { echo $(( $1*8388608+EO )); }
chk() { got=$(dd if=$D bs=1 skip=$(off $1) count=8 2>/dev/null); [ "$got" = "$(printf 'EXT%05d' $1)" ] || { echo BAD$1; return 1; }; }
KS=$(seq 8 150 | awk '!($1==16||$1==48||$1==80||$1==112||$1==144)')
drop() { echo 3 > /proc/sys/vm/drop_caches 2>/dev/null; }
ioe() { dmesg 2>/dev/null | grep -c 'I/O error'; }
case $1 in
 info) echo DEV=$D BLK=$([ -b $D ] && echo 1 || echo 0) SIZEMB=$(( $(cat /sys/block/$(basename $D)/size 2>/dev/null || echo 0) / 2048 )) NEXT=$(echo $KS | wc -w) PRINTK="$(cat /proc/sys/kernel/printk)";;
 w) for k in $KS; do printf 'EXT%05d' $k | dd of=$D bs=1 seek=$(off $k) conv=notrunc 2>/dev/null || echo WERR$k; done; sync; echo RES w ioe=$(ioe);;
 seq) drop; bad=0; for k in $KS; do chk $k || bad=$((bad+1)); done; echo RES seq bad=$bad ioe=$(ioe);;
 rnd) drop; bad=0; for k in $(echo $KS | tr ' ' '\n' | awk 'BEGIN{srand('$2')}{print rand(), $1}' | sort -n | cut -d' ' -f2); do chk $k || bad=$((bad+1)); done; echo RES rnd$2 bad=$bad ioe=$(ioe);;
 big) drop; bad=0; for s in 0 1 2 3 4 5 6 7 8 9 10 11; do dd if=$D bs=1M skip=$((960+s*12)) count=16 of=/dev/null 2>/dev/null || bad=$((bad+1)); done; echo RES big16 rcbad=$bad ioe=$(ioe); drop; dd if=$D bs=1M count=1300 of=/dev/null 2>/dev/null; echo RES sweep1300 rc=$? ioe=$(ioe);;
 bg) (memtest $2 > /tmp/mt.out 2>&1; echo "MTRC=$?" >> /tmp/mt.out) > /dev/null 2>&1 & echo started;;
 mt) echo MTDONE=$(grep -c MTRC /tmp/mt.out) $(grep -o 'MTRC=[0-9]*' /tmp/mt.out) $(tail -n 2 /tmp/mt.out | tr '\n' ' ');;
 printk) echo "<4>WDB""PRINTK probe" > /dev/kmsg; sleep 1; echo probe-sent;;
 tail) dmesg 2>/dev/null | grep -i -B1 -A2 'I/O error' | head -n 12;;
esac
`;
const b64 = Buffer.from(GUEST).toString('base64');
const R = {}; let boot = 0, info = '', pk = '', mtOut = '', tailMsg = '', swapInfo = '', quota = '';
const res = (s, k) => { const m = new RegExp('RES ' + k + '[^\\n]*').exec(s); return m ? m[0] : null; };
const bad = (r) => !r || /bad=[1-9]|rcbad=[1-9]|rc=[1-9]|ioe=[1-9]/.test(r) || /WERR/.test(r);
async function phase(name, args, ms) {
  const out = await sh('sh /tmp/w.sh ' + args, ms || 600000);
  const r = res(out, name) || ('RES ' + name + ' no result: ' + out.slice(-120));
  R[name] = { line: r, out: out.slice(-200) };
  say(`[${TAG}] ${name}: ${r}${/BAD/.test(out) ? ' | ' + (out.match(/BAD\d+/g) || []).slice(0, 8).join(',') : ''}`);
  return r;
}
try {
  const t0 = Date.now();
  await lim(p.goto(BASE + '?engine=unkernel&mem=' + S3MEM), 60000, 'load');
  await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  boot = Date.now() - t0;
  let st = '';
  for (let i = 0; i < 20 && !/swap on|no swap/.test(st); i++) { st = await sh('cat /run/inksoc-swap /run/inksoc-zram 2>/dev/null; echo .', 30000); if (!/swap on|no swap/.test(st)) await p.waitForTimeout(3000); }
  swapInfo = st.slice(-200);
  quota = await p.evaluate(async () => { const e = await navigator.storage.estimate(); return Math.round(e.quota / 1048576) + '/' + Math.round(e.usage / 1048576) + ' MB quota/usage'; }).catch(() => '?');
  say(`[${TAG}] boot ${boot} ms; ${swapInfo}; ${quota}`);
  await sh('rm -f /tmp/w.b64; echo ok', 30000);
  for (let i = 0; i < b64.length; i += 900) await sh(`printf '%s' '${b64.slice(i, i + 900)}' >> /tmp/w.b64; echo ok`, 30000);
  await sh('base64 -d /tmp/w.b64 > /tmp/w.sh; wc -c /tmp/w.sh', 30000);
  info = await sh('sh /tmp/w.sh info', 60000);
  say(`[${TAG}] ${info.slice(-260)}`);
  // printk probe: do kernel messages land in the terminal?
  const pr = await sh('sh /tmp/w.sh printk', 30000);
  pk = /WDBPRINTK/.test(pr) ? 'YES (kernel message shown in the terminal)' : 'no';
  say(`[${TAG}] printk in terminal: ${pk}; ${pr.slice(-160)}`);
  await phase('w', 'w', 600000);
  await inject(3); // WDB-RETRY: 3 failing opens (the most one open survives: tries at 0/50/250/1050 ms)
  await phase('seq', 'seq');
  await inject(3);
  await phase('rnd1', 'rnd 1');
  await inject(3);
  await phase('big', 'big', 900000);
  // memtest in the background (swap disk wdc busy) + reads of wdb
  await sh('sh /tmp/w.sh bg 700', 30000); // round 2: memtest 700 (1000 does not fit CI: 701 MB free), reads repeated until it ends
  for (let i = 0; i < 40; i++) {
    const r = await phase('mt' + i + (i % 2 ? 'seq' : 'rnd'), i % 2 ? 'seq' : 'rnd ' + (i + 5));
    if (i >= 1 && /MTDONE=1/.test(await sh('sh /tmp/w.sh mt', 30000))) break;
  }
  for (let i = 0; i < 60; i++) { mtOut = await sh('sh /tmp/w.sh mt', 30000); if (/MTDONE=1/.test(mtOut)) break; await p.waitForTimeout(10000); }
  say(`[${TAG}] memtest: ${mtOut.slice(-200)}`);
  await inject(3);
  await phase('seq_after', 'seq');
  tailMsg = await sh('sh /tmp/w.sh tail', 30000);
  const txt = await text();
  if (/I\/O error/.test(txt)) say('terminal shows I/O error');
} catch (e) { err = String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
clearTimeout(dog);
await ctx.close().catch(() => {});
finish();
function finish() {
  const names = Object.keys(R);
  const gaveUp = retryLines.filter((l) => /giving up/.test(l)).length, causeOk = retryLines.some((l) => /open failed \(NoModificationAllowedError: injected/.test(l)) && retryLines.some((l) => /open handles \S+=\d+/.test(l));
  const fails = names.filter((n) => bad(R[n].line));
  const pass = names.length >= 7 && !fails.length && !err && causeOk && !gaveUp;
  const sum = [
    `[${TAG}] ${pass ? 'OK (reads survive injected open failures)' : 'FAIL (read error, no cause line, or incomplete)'} WDB-RETRY guest RAM ${S3MEM} MB (${ver}); boot ${boot} ms; ${quota}`,
    `[${TAG}] ${info.replace(/\s+/g, ' ').slice(-110)}; ${names.length} phases, ${names.filter((n) => /^mt/.test(n)).length} read passes during memtest`,
    ...names.slice(0, 7).map((n) => `[${TAG}] ${bad(R[n].line) ? 'FAIL' : 'OK'} ${R[n].line.slice(0, 120)}`),
    `[${TAG}] ${fails.length ? 'FAIL' : 'OK'} failed phases: ${fails.map((n) => n + ' ' + R[n].line.slice(0, 60)).join('; ').slice(0, 200) || 'none'}`,
    `[${TAG}] memtest 700 MB in background: ${mtOut.replace(/\s+/g, ' ').slice(-110)}`,
    `[${TAG}] ${causeOk ? 'OK' : 'FAIL'} cause line logged once per class (${retryLines.length} 'open retry' lines, ${gaveUp} gave up): ${(retryLines[0] || 'none').replace(/\s+/g, ' ').slice(0, 150)}`,
    `[${TAG}] kernel message (printk) lands in the terminal: ${pk}`,
    ...(tailMsg && /I\/O error/.test(tailMsg) ? [`[${TAG}] dmesg: ${tailMsg.slice(0, 280)}`] : []),
    ...(err ? [`[${TAG}] ERROR: ${err.slice(0, 250)}`] : []),
  ].slice(0, 15).join('\n');
  fs.writeFileSync('wdb-read-summary.txt', sum + '\n');
  say('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(pass ? 0 : 1);
}
