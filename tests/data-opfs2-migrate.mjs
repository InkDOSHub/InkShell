// Item DATA-OPFS2: the move of a saved IndexedDB /data to OPFS (WebKit default). One persistent profile:
// 1. boot with ?dataopfs=0 (IndexedDB), write a 16 MB file in ~, sha256; 2. boot with the default: the page moves the disk
// ("/data moved to faster storage"), the file is there with the same sha, /data is OPFS; 3. reload: the file is still there.
// Summary also has the boot times and the page memory.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8181;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
// SH-BISECT: SHV = bb (?sh=busybox on every boot) | def (default) | s3bb (default, but ?sh=busybox on the reload) |
// waitsh | waitsync (default, but the test waits until `inksh auto` of that boot finished [+ sync] before leaving) |
// bbkill (?sh=busybox, but an unsynced write of the dash copy right before leaving each boot) |
// bind | selftest | nopasswd (?sh=busybox everywhere + that part of `inksh dash` run by hand after the move)
const SHV = process.env.SHV || 'def';
const sq = (n) => (SHV === 'bb' || /^(bind|selftest|nopasswd|bbkill)$/.test(SHV) || (SHV === 's3bb' && n === 3)) ? '&sh=busybox' : '';
const out = []; let ok = true;
const note = (m) => out.push(`     ${m}`);
const check = (c, m) => { out.push(`${c ? 'OK  ' : 'FAIL'} ${m}`); if (!c) ok = false; };
function web() {
  try {
    let best = 0, pid = 0;
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[3])) continue;
      if ((WK ? /WebProcess/ : /--type=renderer/).test(m[3]) && +m[2] > best) { best = +m[2]; pid = +m[1]; }
    }
    if (!pid) return null;
    let pss = 0; for (const ln of fs.readFileSync('/proc/' + pid + '/smaps_rollup', 'utf8').split('\n')) { const p = /^Pss:\s+(\d+)/.exec(ln); if (p) pss += +p[1]; }
    return Math.round(pss / 1024);
  } catch (e) { return null; }
}
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) { // the SDK reads the distro disk in ranges
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

let MIGOK = 'not reached', ctx = null, p = null, k = 0; const DM = [], T0 = Date.now();
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(300); } };
const step = async (cmd, ms = 120000) => {
  const id = 'm' + (++k);
  await p.evaluate(() => term.clear()); await p.waitForTimeout(300);
  await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`);
  const s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms) || '';
  const f = (key) => { const m = [...s.matchAll(new RegExp(key + '=(\\S+)', 'g'))]; return m.length ? m[m.length - 1][1] : undefined; };
  f.raw = s; return f;
};
const WAITSH = 'i=0; while [ ! -s /run/inksoc-sh ] && [ $i -lt 100 ]; do sleep 1; i=$((i+1)); done; echo W=$i ST=$(tr " " _ < /run/inksoc-sh 2>/dev/null | cut -c1-90)';
const KILL = 'B=/bin/busybox; $B cp /usr/lib/inksoc/dash.wasm /usr/bin/dash.k && $B mv -f /usr/bin/dash.k /usr/bin/dash.kk; echo K=$?';
const leave = async (lab) => { // what the test does before it leaves a boot
  if (SHV === 'waitsh' || SHV === 'waitsync') { const r = await step(WAITSH + (SHV === 'waitsync' ? '; sync; sleep 2' : ''), 130000); note(`${lab} before leaving: ` + (/W=\d+ ST=\S*/.exec(r.raw.replace(/\s+/g, ' ').replace(/^.*?m\d+""-END/, '')) || [r.raw.slice(-80)])[0]); }
  if (SHV === 'bbkill') { const r = await step(KILL, 60000); note(`${lab} before leaving: unsynced write ` + (/K=\d+/.exec(r.raw) || ['?'])[0]); }
};
const DIAG = `echo SH=$(readlink /proc/$$/exe) BS=$(readlink /bin/sh) ST=$(tr " " _ < /run/inksoc-sh 2>/dev/null | cut -c1-70); ls -la /root | cut -c1-70 | tr "\\n" "|"; echo; mount | grep -E "wdb|/data|/root|shx" | cut -c1-80 | tr "\\n" "|"; echo; grep -c ":/bin/ash$" /etc/passwd`;
const diag = async (lab) => { const v = await step(DIAG, 60000); note(lab + ': ' + v.raw.replace(/\n/g, ' ').replace(/\s+/g, ' ').slice(0, 700)); };
const VAR = {
  bind: 'B=/bin/busybox; $B cp /usr/lib/inksoc/dash.wasm /run/dashx && $B chmod 755 /run/dashx && $B cp /bin/busybox /usr/lib/inksoc/shx.t && $B mount --bind /run/dashx /usr/lib/inksoc/shx.t; echo BIND=$(/usr/lib/inksoc/shx.t -c "echo sh-\\$((6*7))" 2>&1 | tr " " _)',
  selftest: 'B=/bin/busybox; $B cp /usr/lib/inksoc/dash.wasm /usr/bin/dash.new && $B chmod 755 /usr/bin/dash.new && $B mv -f /usr/bin/dash.new /usr/bin/dash; echo ST3=$($B timeout 30 /usr/bin/dash -c "x=\\$(echo hi); echo ok-\\$x; exit 3" 2>&1 | tr " " _)',
  nopasswd: "sed '/sed -i/d' /usr/local/bin/inksh > /tmp/inksh2 && chmod 755 /tmp/inksh2 && echo NP=$(/tmp/inksh2 dash 2>&1 | tr ' ' _ | cut -c1-90)",
};
const boot = async (q) => {
  const t0 = Date.now();
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0${q}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  const s = await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000);
  if (!s) throw new Error('no prompt (' + q + ')');
  await p.waitForTimeout(4000);
  return { ms: Date.now() - t0, screen: await text() };
};
const kw = () => p.evaluate(async () => { try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('kwdisk'); const n = []; for await (const x of d.keys()) n.push(x); return n.join(',') || 'empty'; } catch (e) { return 'none'; } });
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'mig-')), { viewport: { width: 1200, height: 800 } });
  p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => DM.push('pageerror ' + String(e.message).slice(0, 100)));
  p.on('console', (m) => { const t = m.text(); if (/data disk|moved|IndexedDB|OPFS|datamove|\[host\]|error|inksh|another tab|lock|persistent|copy in memory/i.test(t)) { console.log('[console] ' + t.slice(0, 200)); DM.push(Math.round((Date.now() - T0) / 1000) + 's ' + t.slice(0, 110)); } });
  // 1. IndexedDB disk with a file
  let b = await boot('&dataopfs=0' + sq(1));
  let v = await step('head -c 16777216 /dev/urandom > ~/mig.bin; sync; echo H=$(sha256sum ~/mig.bin | cut -c1-64)');
  const h = v('H');
  check(/^[0-9a-f]{64}$/.test(h || ''), `1. IndexedDB /data: 16 MB file written (boot ${b.ms} ms, OPFS kwdisk: ${await kw()})`);
  await leave('step 1');
  await p.goto('about:blank'); await p.waitForTimeout(3000);
  // 2. default boot: the move
  b = await boot(sq(2));
  const moved = /\/data moved to faster storage[^\]]*\]/.exec(b.screen), stays = /\/data stays in IndexedDB[^\]]*\]/.exec(b.screen);
  v = await step('echo H2=$(sha256sum ~/mig.bin 2>/dev/null | cut -c1-64) RM=$(tr " " "_" < /run/inksoc-room 2>/dev/null || echo none)');
  const opfs = await kw(), ls = await p.evaluate(() => { try { return localStorage.getItem('inksoc-data-backend'); } catch (e) { return '?'; } });
  check(!!moved, `2. move at boot: ${moved ? moved[0] : stays ? stays[0] : 'no message'} (boot ${b.ms} ms, page ${web()} MB)`);
  check(v('H2') === h, `2. file after the move: ${v('H2') === h ? 'same sha256' : 'DIFFERS/missing (' + (v('H2') || '-') + ')'}; OPFS kwdisk: ${opfs}; backend ${ls}`);
  note(`room: ${v('RM')}`); note('move log: ' + (DM.slice(-3).join(' | ') || 'none'));
  await diag('after move');
  if (VAR[SHV]) { const r = await step(VAR[SHV] + '; sync; sleep 2', 120000); note(`variant ${SHV}: ` + r.raw.replace(/\s+/g, ' ').slice(0, 300)); await diag('after variant'); }
  await p.waitForTimeout(8000); // the moved IndexedDB blocks are removed after a good boot
  const idb = await p.evaluate(async () => { try { return (await indexedDB.databases()).map((d) => d.name).join(',') || 'none'; } catch (e) { return '?'; } });
  note(`IndexedDB databases after the move: ${idb}`);
  await leave('step 2');
  await p.goto('about:blank'); await p.waitForTimeout(3000);
  // 3. reload: still on OPFS, file still there
  b = await boot(sq(3));
  v = await step('echo H3=$(sha256sum ~/mig.bin 2>/dev/null | cut -c1-64); echo H3E=$(sha256sum ~/mig.bin 2>&1 | tr " " _ | cut -c1-90); ls -l ~/mig.bin; echo ok > ~/w && echo RW=$(cat ~/w)');
  await diag('after reload');
  { const r = await step('ls -la /data | cut -c1-60 | tr "\\n" "|"; echo; cat /proc/cmdline | cut -c1-150; df / /data | tr -s " " | tr "\\n" "|"; echo', 60000); note('data/cmdline/df: ' + r.raw.replace(/\s+/g, ' ').slice(0, 600)); }
  note('reload boot screen: ' + b.screen.split('\n').filter((l) => l.trim()).slice(-14).join(' | ').slice(0, 900));
  note('console: ' + DM.slice(-8).join(' | ').slice(0, 700));
  note('OPFS kwdisk after reload: ' + await kw());
  note(`reload: H3=${v('H3') || '-'} H3E=${v('H3E') || '-'}`);
  MIGOK = v('H3') === h ? 'YES' : 'NO';
  check(v('H3') === h && v('RW') === 'ok' && !/moved to faster storage/.test(b.screen), `3. reload: file ${v('H3') === h ? 'same sha256' : 'DIFFERS/missing'}, ~ writable ${v('RW') === 'ok' ? 'yes' : 'NO'}, no second move (boot ${b.ms} ms, page ${web()} MB)`);
} catch (e) {
  check(false, String(e && e.message || e));
  // where it stopped: the last host/move console lines and the end of the terminal
  for (const l of DM.slice(-6)) note('log ' + l);
  try { note('terminal: ' + (await text()).trim().split('\n').slice(-3).join(' | ').slice(0, 220)); } catch (x) {}
}
if (ctx) await ctx.close().catch(() => {});
srv.close();
out.unshift(`VARIANT ${SHV}: mig.bin after reload = ${MIGOK}`);
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'} [${TAG}]`);
const s = ['=== SUMMARY ===', ...out].join('\n'); console.log(s); fs.writeFileSync('migrate-summary.txt', s + '\n');
process.exit(ok ? 0 : 1);
