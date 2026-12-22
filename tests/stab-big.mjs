// Item STAB-BIG (owner 5/12: "what works must work for big files"): the real page (unkernel, WebKit, ?net=0) with
// A. a 1 GB file in ~ (the saved disk): create from /dev/urandom, sha256sum, cp, sha256sum of the copy (must match), rm;
// B. a 2 GB file in a folder of this device at /mnt (folder input, read in slices by mnt-fs.js): sha256sum (vs native),
//    dd 256 MB from the middle; C. the shell is still alive. Page memory (web content PSS) and free disk at every step.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8180, MB = 1048576, A_MB = +(process.env.A_MB || 1024), B_MB = +(process.env.B_MB || 2048), CAP = +(process.env.CAP || 1500);
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = []; let ok = true;
const note = (msg) => out.push(`     ${msg}`);
const check = (c, msg) => { out.push(`${c ? 'OK  ' : 'FAIL'} ${msg}`); if (!c) ok = false; };
const done = () => { out.push(`RESULT ${ok ? 'PASS' : 'FAIL'}`); const s = ['=== SUMMARY ===', ...out].join('\n'); say(s); fs.writeFileSync('stab-big-summary.txt', s + '\n'); };

function web() { // the biggest web content process: total PSS (MB)
  try {
    let best = 0, pid = 0;
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || /\bnode\b/.test(m[3])) continue;
      if ((WK ? /WebProcess/ : /--type=renderer/).test(m[3]) && +m[2] > best) { best = +m[2]; pid = +m[1]; }
    }
    if (!pid) return null;
    let pss = 0, anon = 0; for (const ln of fs.readFileSync('/proc/' + pid + '/smaps_rollup', 'utf8').split('\n')) { const p = /^Pss:\s+(\d+)/.exec(ln); if (p) pss += +p[1]; const q = /^Pss_Anon:\s+(\d+)/.exec(ln); if (q) anon += +q[1]; }
    globalThis.ANON = Math.round(anon / 1024);
    return Math.round(pss / 1024);
  } catch (e) { return null; }
}

// B: a 2 GB file in a folder of "this device": 64 MB of random data at the start, the rest a hole (zeros); native sha256
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stabbig-'));
const big = path.join(dir, 'big.bin');
{ const fd = fs.openSync(big, 'w'); const r = crypto.randomBytes(64 * MB); fs.writeSync(fd, r, 0, r.length, 0); fs.ftruncateSync(fd, B_MB * MB); fs.closeSync(fd); }
const B_SHA = execSync(`sha256sum ${big}`, { encoding: 'utf8' }).split(' ')[0];
const MID_SHA = execSync(`dd if=${big} bs=1M skip=${Math.floor(B_MB / 2)} count=256 2>/dev/null | sha256sum`, { encoding: 'utf8' }).split(' ')[0];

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

let ctx = null, peak = 0;
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-p-')), { viewport: { width: 1200, height: 800 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const KLOG = []; p.on('console', (m) => { const t = m.text(); if (/EXT4|I\/O error|wdb|wda|blk_update|Buffer I\/O|remount|disk|quota/i.test(t)) { KLOG.push(t.slice(0, 160)); say('[console] ' + t.slice(0, 200)); } });
  globalThis.KLOG = KLOG;
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1200)); return null; } await p.waitForTimeout(300); } };
  const iv = setInterval(() => { const v = web(); if (v && v > peak) peak = v; }, 500);
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0${process.env.DATAOPFS ? '&dataopfs=' + process.env.DATAOPFS : ''}${process.env.EXTRA || ''}`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000)) throw new Error('no prompt');
  await p.waitForTimeout(5000);
  if (process.env.COI && !(await p.evaluate(() => self.crossOriginIsolated))) { // WASM-HASH-MEM: as on a phone after the first visit: the
    // service worker controls the page and answers it isolated, so WebAssembly programs use the SharedArrayBuffer path
    await p.reload(); await p.evaluate(() => { if (!w) $('start').click(); });
    if (!await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000)) throw new Error('no prompt after reload');
    await p.waitForTimeout(5000);
  }
  note(`page isolated (SharedArrayBuffer path): ${await p.evaluate(() => self.crossOriginIsolated)}`);
  let k = 0;
  const step = async (name, cmd, ms) => {
    const id = 'b' + (++k); peak = 0; const t0 = Date.now();
    await p.evaluate(() => term.clear()); await p.waitForTimeout(400);
    await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`);
    const s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms);
    const v = (key) => { const m = [...(s || '').matchAll(new RegExp(key + '=([^\\s$]\\S*)', 'g'))]; return m.length ? m[m.length - 1][1] : undefined; };
    const r = { s: (Date.now() - t0) / 1000, pss: peak, v, done: !!s };
    say(`[${TAG}] ${name}: ${r.done ? 'done' : 'NOT DONE'} in ${r.s.toFixed(1)} s, page PSS peak ${peak} MB`);
    return r;
  };
  const df = 'AV=$(df -m ~ | awk \'NR==2 {print $4}\')';
  { // item DATA-OPFS: where /data lives (OPFS kwdisk entries in this browser) and how the guest sees it
    const kw = await p.evaluate(async () => { try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('kwdisk'); const n = []; for await (const k of d.keys()) n.push(k); return n.join(','); } catch (e) { return 'none'; } });
    note(`OPFS kwdisk: ${kw}; dataopfs=${process.env.DATAOPFS || 'off'}; variant ${process.env.VARIANT || '-'} (A ${A_MB} MB${process.env.EXTRA ? ', ' + process.env.EXTRA : ''})`);
  }
  // item DATA-OPFS: inksoc-uk-setup runs after the prompt; wait for its /data room line (OPFS disk) before writing
  { const m = await step('room', `i=0; while [ ! -e /run/inksoc-room ] && [ $i -lt ${process.env.DATAOPFS === '0' ? 0 : 60} ]; do sleep 1; i=$((i+1)); done; echo RM=$(tr " " "_" < /run/inksoc-room 2>/dev/null || echo none)`, 90000); note('guest room: ' + (m.v('RM') || '?')); }
  { const m = await step('probe', "echo MT=$(grep ' /data ' /proc/mounts | cut -d' ' -f1,3,4 | tr ' ,' '__') HM=$(df -m ~ | awk 'NR==2 {print $1\"_\"$2\"_\"$6}')", 30000); note(`guest: /data ${m.v('MT')}; ~ on ${m.v('HM')}`); }
  // one step: run, wait for the end marker, read KEY=value pairs; time and page memory
  // A (A_SKIP=1: item MNT-CI runs only B)
  let r;
  if (!process.env.A_SKIP) {
  r = await step('A create', `rm -f ~/b ~/b2; ${df}; head -c ${A_MB * MB} /dev/urandom > ~/b 2>/tmp/aerr; echo RC=$? AERR=$(head -c 60 /tmp/aerr | tr ' ' '_'); sync; echo SZ=$(stat -c %s ~/b) AV=$AV`, 600000);
  // item DATA-OPFS: past this browser's quota the write must stop cleanly ("No space left on device"), /data still writable
  const fullA = +r.v('SZ') === A_MB * MB, enospcA = /No_space|I\/O_error/i.test(r.v('AERR') || '') && !globalThis.KLOG.some((l) => /QuotaExceeded|quota has been exceeded/i.test(l)) /* not ext4's 'Quota mode: disabled' */;
  check(r.done && (fullA || enospcA), `A ${A_MB} MB file in ~ ${fullA ? 'created' : 'stopped: ' + (r.v('AERR') || '?') + ' at ' + Math.round(+r.v('SZ') / MB) + ' MB'}: ${r.s.toFixed(0)} s (${(A_MB / r.s).toFixed(1)} MB/s), free before ${r.v('AV')} MB, page peak ${r.pss} MB`);
  // HOST-WAIT/MIRROR-SMALL: hashtools now installs offline (page mirror), and the WebAssembly sha256sum of this file raised the page
  // peak to 1514 MB (BusyBox: 936 MB; item WASM-HASH-MEM, open). Part A measures the disk, so its hashes stay BusyBox's.
  r = await step('A sha', 'H1=$(/bin/busybox sha256sum ~/b | cut -c1-64); echo H1=$H1', 600000); const h1 = r.v('H1');
  check(r.done && /^[0-9a-f]{64}$/.test(h1 || ''), `A sha256sum ${A_MB} MB: ${r.s.toFixed(0)} s (${(A_MB / r.s).toFixed(1)} MB/s), page peak ${r.pss} MB`);
  r = await step('A cp', `ls -l ~/b | tr -s ' ' | cut -d' ' -f5 | sed 's/^/BSZ=/'; cp ~/b ~/b2 2>/tmp/cperr; echo CPRC=$? CPERR=$(head -c 80 /tmp/cperr | tr ' ' '_'); sync; ${df}; echo H2=$(/bin/busybox sha256sum ~/b2 | cut -c1-64) AV2=$AV`, 900000);
  note(`A cp: size of ~/b before ${r.v('BSZ')}, cp rc ${r.v('CPRC')} ${r.v('CPERR') || ''}`);
  note('A kernel/disk log (last 4 matching): ' + (globalThis.KLOG.slice(-4).join(' | ') || 'none').slice(0, 600));
  { const m = await step('A dmesg', "echo DM=$(dmesg 2>&1 | grep -iE 'error|remount|read-only|abort|kwblk' | tail -n 4 | tr ' ' '_' | tr '\\n' ';' | head -c 600)", 30000); note('A dmesg: ' + (m.v('DM') || '?')); }
  const enospcB = /No_space/i.test(r.v('CPERR') || '');
  check(r.done && (r.v('H2') === h1 || enospcB), `A cp${enospcB ? ' stopped cleanly (No space left)' : ''} + sha256sum of the copy: ${r.s.toFixed(0)} s, copy ${r.v('H2') === h1 ? 'matches' : 'DIFFERS'}, free ${r.v('AV2')} MB, page peak ${r.pss} MB`);
  r = await step('A rm', `rm -f ~/b ~/b2; sync; ${df}; echo AV3=$AV; echo ok > ~/rwtest && sync && echo RW=$(cat ~/rwtest); rm -f ~/rwtest; grep -q ' /data [^ ]* ro[, ]' /proc/mounts && echo RO=1`, 300000);
  check(r.done && r.v('RW') === 'ok' && r.v('RO') !== '1', `A ~ still writable after: ${r.v('RW') === 'ok' && r.v('RO') !== '1' ? 'yes' : 'NO (read-only /data)'}`);
  check(r.done, `A rm: ${r.s.toFixed(1)} s, free after ${r.v('AV3')} MB`);
  await p.waitForTimeout(30000); note(`A page memory 30 s after rm: ${web()} MB`);
  }
  if (!process.env.B_SKIP) {
  // B
  await p.setInputFiles('#mountdir', dir);
  r = await step('B mount', 'i=0; while [ $i -lt 60 ] && ! ls /mnt/*/big.bin >/dev/null 2>&1; do sleep 1; i=$((i+1)); done; echo BF=$(ls /mnt/*/big.bin) BS=$(stat -c %s /mnt/*/big.bin)', 120000);
  const bf = r.v('BF');
  if (!bf) { const t = await text(); note('B screen: ' + t.split('\n').filter((l) => /mnt|mount|could not/i.test(l)).slice(-3).join(' | ').slice(0, 220)); const m = await step('B ls', 'echo LS=$(ls -la /mnt | tr -s " " | tr "\\n" ";" | head -c 200)', 30000); note('B ls /mnt: ' + (m.v('LS') || '?'));
    const pg = await p.evaluate(() => JSON.stringify({ page: [...mounted.keys()], worker: !!w, uk: (window.__uk && window.__uk.mounts) || null })).catch((e) => 'eval error ' + e.message); note('B page mounts: ' + pg);
    const pm = await step('B proc', "echo PM=$(grep -c ' /mnt' /proc/mounts) PL=$(grep ' /mnt' /proc/mounts | cut -d' ' -f2,3 | tr ' \\n' '_;' | head -c 200)", 30000); note(`B /proc/mounts: ${pm.v('PM')} ${pm.v('PL') || ''}`); }
  check(r.done && +r.v('BS') === B_MB * MB, `B folder at ${bf} with the ${B_MB} MB file (size ${r.v('BS')})`);
  if (bf && process.env.PACE) { // item PACE: does a slower read let WebKit's GC keep the page lower? 1 GB per run, paced in the guest
    // (8 MB dd pieces + sleep), page cache dropped and 20 s of rest before each run; order repeated twice for the noise
    for (const rate of [0, 25, 12, 0, 25, 12]) {
      await step('PACE drop', 'sync; echo 3 > /proc/sys/vm/drop_caches; echo DR=1', 60000); await p.waitForTimeout(20000);
      const base = web();
      const nap = rate ? (8 / rate).toFixed(2) : '0';
      const m = await step('PACE ' + (rate || 'full') , `i=0; while [ $i -lt 1024 ]; do dd if=${bf} of=/dev/null bs=1M skip=$i count=8 2>/dev/null; i=$((i+8)); [ ${nap} = 0 ] || sleep ${nap}; done; echo PD=$i`, 600000);
      check(m.done && m.v('PD') === '1024', `PACE ${rate ? rate + ' MB/s target' : 'unpaced'}: 1 GB in ${m.s.toFixed(1)} s (${(1024 / m.s).toFixed(1)} MB/s real), page PSS before ${base} MB, peak ${m.pss} MB (+${m.pss - base}), after ${web()} MB`);
    }
  } else if (bf && process.env.HASHMEM) { // item WASM-HASH-MEM: page memory of sha256sum of the /mnt file, BusyBox vs the WebAssembly build
    const inst = await step('HM install', 'apk add hashtools > /tmp/hm.log 2>&1; echo HI=$?; ls -l /usr/local/bin/sha256sum | tr -s " " | cut -d" " -f5 | sed "s/^/HS=/"', 120000);
    note(`HASHMEM: apk add hashtools rc ${inst.v('HI')}, file ${inst.v('HS')} bytes`);
    const hf = process.env.HMHOME ? '/root/hm' : bf;
    if (process.env.HMHOME) { const c = await step('HM create', `dd if=/dev/urandom of=/root/hm bs=1M count=${process.env.HMHOME} 2>/dev/null; sync; ls -l /root/hm | tr -s ' ' | cut -d' ' -f5 | sed 's/^/HZ=/'`, 600000); note(`HASHMEM file in ~: ${c.v('HZ')} bytes`); }
    for (const [name, cmd] of [['busybox', '/bin/busybox sha256sum'], ['wasm', '/usr/local/bin/sha256sum'], ['wasm', '/usr/local/bin/sha256sum']]) {
      await step('HM drop', 'sync; echo 3 > /proc/sys/vm/drop_caches; echo DR=1', 60000); await p.waitForTimeout(20000);
      const base = web();
      const probe = name.startsWith('wasm') ? (async () => { await p.waitForTimeout(10000); const pre = web();
        const r = await p.evaluate(async () => { try { if (!performance.measureUserAgentSpecificMemory) return 'coi=' + self.crossOriginIsolated + ' sw=' + !!(navigator.serviceWorker && navigator.serviceWorker.controller); const m = await performance.measureUserAgentSpecificMemory(); return JSON.stringify({ total: Math.round(m.bytes / 1048576), parts: m.breakdown.filter((b) => b.bytes > 4 << 20).map((b) => [Math.round(b.bytes / 1048576), b.types.join('+'), (b.attribution[0] || {}).scope || '', ((b.attribution[0] || {}).url || '').split('/').pop().slice(0, 40)]) }); } catch (e) { return 'err ' + e.message; } }).catch((e) => 'eval ' + e.message);
        note(`  mid-run: PSS ${pre} MB, measureUserAgentSpecificMemory ${r}, PSS after it ${web()} MB`); })() : null;
      const m = await step('HM ' + name, `( mn=999999; while :; do f=$(awk '/^MemFree/ {print int($2/1024)}' /proc/meminfo); [ $f -lt $mn ] && mn=$f && echo $mn > /tmp/mn; sleep 0.5; done ) & sp=$!; f0=$(awk '/^MemFree/ {print int($2/1024)}' /proc/meminfo); ${cmd} ${hf} | cut -c1-64 | sed 's/^/HH=/'; kill $sp; echo GF0=$f0 GMIN=$(cat /tmp/mn) GF1=$(awk '/^MemFree/ {print int($2/1024)}' /proc/meminfo) SK=$(awk '/^(Slab|SUnreclaim)/ {printf "%s%d,", $1, $2/1024}' /proc/meminfo)`, 900000);
      if (probe) await probe;
      note(`  guest MemFree before ${m.v('GF0')} MB, min ${m.v('GMIN')}, after ${m.v('GF1')}; ${m.v('SK')}`);
      check(m.done, `HASHMEM ${name}: ${B_MB} MB in ${m.s.toFixed(1)} s (${(B_MB / m.s).toFixed(1)} MB/s), page PSS before ${base} MB, peak ${m.pss} MB (+${m.pss - base}), after ${web()} MB, anon ${globalThis.ANON} MB`);
    }
  } else if (bf && process.env.MNT_MEM) { // item MNT-MEM: does the page grow per MB read from /mnt, or only up to a bound?
    const ms = () => p.evaluate(async () => { const m = await import('./mnt-fs.js?v=3'); const s = m.stats; return `slices ${s.slices}, sliced ${Math.round(s.sliced / 1048576)} MB, peak cache ${Math.round(s.peakCache / 1048576)} MB, hits ${s.hits}`; }).catch((e) => 'stats error ' + e.message);
    const ram = await step('MEM ram', "echo MT=$(awk '/^MemTotal/ {print int($2/1024)}' /proc/meminfo)", 30000);
    note(`MNT-MEM: guest RAM ${ram.v('MT')} MB; before reads page PSS ${web()} MB, anon ${globalThis.ANON} MB`);
    for (const [name, n] of [['256 MB', 256], ['1 GB', 1024], ['2 GB', 2048], ['2 GB again', 2048]]) {
      const m = await step('MEM ' + name, `dd if=${bf} of=/dev/null bs=1M count=${n} 2>/dev/null; echo CA=$(awk '/^Cached/ {print int($2/1024)}' /proc/meminfo)`, 600000);
      check(m.done, `MNT-MEM read ${name}: ${m.s.toFixed(1)} s (${(n / m.s).toFixed(1)} MB/s), page PSS peak ${m.pss} MB, now ${web()} MB, anon ${globalThis.ANON} MB, guest Cached ${m.v('CA')} MB; ${await ms()}`);
    }
    await step('MEM drop', 'sync; echo 3 > /proc/sys/vm/drop_caches; echo DR=1', 60000);
    await p.waitForTimeout(30000); note(`MNT-MEM 30 s after drop_caches: page PSS ${web()} MB, anon ${globalThis.ANON} MB`);
  } else if (bf) {
    r = await step('B sha', `echo BH=$(sha256sum ${bf} | cut -c1-64)`, 900000);
    check(r.done && r.v('BH') === B_SHA, `B sha256sum ${B_MB} MB from /mnt: ${r.s.toFixed(0)} s (${(B_MB / r.s).toFixed(1)} MB/s), ${r.v('BH') === B_SHA ? 'matches native' : 'DIFFERS from native'}, page peak ${r.pss} MB`);
    r = await step('B dd', `echo BM=$(dd if=${bf} bs=1M skip=${Math.floor(B_MB / 2)} count=256 2>/dev/null | sha256sum | cut -c1-64)`, 300000);
    check(r.done && r.v('BM') === MID_SHA, `B dd 256 MB from the middle: ${r.s.toFixed(1)} s, ${r.v('BM') === MID_SHA ? 'matches' : 'DIFFERS'}, page peak ${r.pss} MB`);
  }
  }
  r = await step('C alive', 'echo AL=$((6*7))', 60000);
  check(r.v('AL') === '42', 'C shell still alive');
  clearInterval(iv);
} catch (e) { check(false, String(e && e.message || e)); }
if (ctx) await ctx.close().catch(() => {});
srv.close();
const peaks = out.map((l) => +((/page peak (\d+) MB/.exec(l) || [])[1] || 0));
check(Math.max(...peaks) <= CAP, `page peak ${Math.max(...peaks)} MB <= ${CAP} MB [${TAG}]`);
done();
process.exit(ok ? 0 : 1);
