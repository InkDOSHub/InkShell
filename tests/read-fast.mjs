// Item READ-FAST (owner 9/12: "big bottleneck, practically a stability element"): where the time of reading a big file goes for
// WebAssembly programs in the real page [CI-WebKit], and the gain of the fix (the guest stub gives a pipe it reads or writes 1 MiB
// of room; INK_PIPEBIG=0 in the program's environment = the old 64 KiB pipe, the "before" of the same page).
// 100 MB file on the Linux disk (~): kernel read (busybox dd, cold and warm), WASM sha256sum / wc -l on the file, on stdin from the
// file, and through a pipe (busybox cat | WASM, WASM cat | busybox, WASM | WASM), before vs after. Guest clock (/proc/uptime, real
// time since STAB-CLOCK-FIX). Results must be byte-identical (same sha256 / count everywhere). One browser, 2 reps (min).
// hashtools (hashsum.wasm, the iPhone's sha256sum) comes from the release (HASHSUM file, sha256 checked by the workflow) and is
// added to this test server's catalog mirror, so apk installs it offline (?net=0) as on a page that mirrors it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const PORT = 8171, MB = +(process.env.MB || 100), REPS = 2;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const HASHSUM = process.env.HASHSUM || '';
const HS_SHA = '06b833ca3ad90fb715b30f4f7787ad02d25b40792b1075cbb6de7bd196cb65b1', HS_SIZE = 321558;
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
// timing: /proc/uptime before and after, inline (10 ms steps; round 1's shell function `now` read 0 for every command)
const T0 = 'a=$(cat /proc/uptime)', T1 = (k) => `b=$(cat /proc/uptime); echo "R_${k}=$(echo $a $b | awk '{printf "%d", ($3-$1)*1000}')`;
const F = '~/rf';
// [key, command, kind]  kind: h = prints a sha256, c = prints a count, '' = nothing to check
const B0 = 'INK_PIPEBIG=0 ', WS = '/usr/local/bin/sha256sum'; // the WASM build itself, not the busybox-or-WASM dispatcher in /usr/local/sbin
const WORK = [
  ['dd_warm', `busybox dd if=${F} of=/dev/null bs=1M`, ''],
  ['bb_sha_file', `busybox sha256sum ${F}`, 'h'],
  ['w_sha_file', `${WS} ${F}`, 'h'],
  ['w_sha_stdin', `${WS} < ${F}`, 'h'],
  ['bb_pipe_bbsha', `busybox cat ${F} | busybox sha256sum`, 'h'],
  ['pipe_wsha_before', `busybox cat ${F} | ${B0}${WS}`, 'h'],
  ['pipe_wsha_after', `busybox cat ${F} | ${WS}`, 'h'],
  ['w_wc_file', `wc -l ${F}`, 'c'],
  ['pipe_wc_before', `busybox cat ${F} | ${B0}wc -l`, 'c'],
  ['pipe_wc_after', `busybox cat ${F} | wc -l`, 'c'],
  ['wcat_before', `${B0}coreutils cat ${F} | busybox wc -l`, 'c'],
  ['wcat_after', `coreutils cat ${F} | busybox wc -l`, 'c'],
  ['ww_before', `${B0}coreutils cat ${F} | ${B0}${WS}`, 'h'],
  ['ww_after', `coreutils cat ${F} | ${WS}`, 'h'],
  // WRITE-GATHER (20/12): WASM program writes (uutils cat: 64 KiB each) to a file / a pipe, before (INK_SMALLGATHER=1: 256 KiB / 64 KiB
  // gathers) vs after (1 MiB); busybox cat | busybox dd is the guest-only reference
  ['bb_cat_bbnull', `busybox cat ${F} | busybox dd of=/dev/null bs=1M`, ''],
  ['wcat_null', `{ coreutils cat ${F} > /dev/null; }`, ''],
  ['wfile_before', `{ INK_SMALLGATHER=1 coreutils cat ${F} > ~/rf2; }`, ''],
  ['wfile_after', `{ coreutils cat ${F} > ~/rf2; }`, ''],
  ['wpipe_before', `INK_SMALLGATHER=1 coreutils cat ${F} | busybox dd of=/dev/null bs=1M`, ''],
  ['wpipe_after', `coreutils cat ${F} | busybox dd of=/dev/null bs=1M`, ''],
  ['wsha_file_after', `${WS} ~/rf2`, 'h'],
];
const out = [];
const done = (lines) => { const s = ['=== SUMMARY ===', ...lines].join('\n'); say(s); fs.writeFileSync('read-fast-summary.txt', s + '\n'); };

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/catalog/mirror.txt' && HASHSUM) { // the repo's mirror list + hashsum.wasm (served below)
    const t = fs.readFileSync(path.join(root, 'catalog/mirror.txt'), 'utf8').replace(/\n?$/, '\n') + `${HS_SHA}\t${HS_SIZE}\thashsum.wasm?v=7\n`;
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end(t); return;
  }
  const p = u.pathname === '/catalog/hashsum.wasm' && HASHSUM ? HASHSUM : path.join(root, decodeURIComponent(u.pathname));
  if ((p !== HASHSUM && !p.startsWith(root)) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' };
  const size = fs.statSync(p).size, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

let ctx = null, ok = false;
const ms = {}, val = {}; let cold = null, setupOut = '', inkBig = '';
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'rf-p-')), { viewport: { width: 1200, height: 800 } });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0`);
  await p.evaluate(() => { if (!w) $('start').click(); });
  if (!await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000)) throw new Error('no prompt');
  await p.waitForTimeout(5000);
  let k = 0;
  const sh = async (cmd, ms = 300000) => { const id = 'q' + (++k); await p.evaluate(() => term.clear()); await p.waitForTimeout(300); await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`); const s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms); if (!s) throw new Error(cmd.slice(0, 60) + ': no end'); return s; };
  setupOut = (await sh('apk add coreutils hashtools 2>&1 | tail -n 2; ls /usr/local/bin/sha256sum /usr/local/bin/wc', 300000)).split('\n').filter((l) => /OK|ERROR|\/usr/.test(l)).join(' | ').slice(0, 200);
  say('setup: ' + setupOut);
  await sh(`head -c ${MB * 1048576} /dev/urandom > ${F}; sync; ls -l ${F}`, 300000);
  // cold: the page cache dropped first (root only; the timing does not include the drop)
  const c = await sh(`sync; echo 3 > /proc/sys/vm/drop_caches 2>/dev/null && { ${T0}; busybox dd if=${F} of=/dev/null bs=1M 2>/dev/null; ${T1('cold')}"; }`, 300000);
  const cm = /R_cold=(\d+)/.exec(c); cold = cm ? +cm[1] : null;
  for (let r = 0; r < REPS; r++) for (const [key, cmd] of WORK) {
    const s = await sh(`${T0}; ${cmd} > /tmp/rf.o 2>&1; ${T1(key)} $(head -c 100 /tmp/rf.o | tr '\\n' ' ')"`, 300000);
    const m = new RegExp('R_' + key + '=(\\d+) ?(.*)').exec(s);
    if (!m) continue;
    if (ms[key] == null || +m[1] < ms[key]) ms[key] = +m[1];
    val[key] = (m[2] || '').trim().split(/\s+/)[0] || '';
    say(`[${TAG}] rep ${r + 1} ${key}: ${m[1]} ms  ${m[2].slice(0, 80)}`);
  }
  const ib = await sh(`rm -f ${F} ~/rf2; sync; INKCHECK_BIG_MB=${MB} timeout 600 inkcheck --step big 2>&1 | tail -n 1`, 650000);
  inkBig = (ib.split('\n').find((l) => /MB written/.test(l)) || ib.split('\n').filter(Boolean).slice(-2, -1)[0] || '').trim();
  ok = WORK.every(([key]) => ms[key] != null);
} catch (e) { out.push('FAIL ' + (e && e.message || e)); }
if (ctx) await ctx.close().catch(() => {});
srv.close();
const rate = (key) => ms[key] != null ? `${ms[key]} ms = ${Math.round(MB * 1000 / Math.max(1, ms[key]))} MB/s` : '?';
const hs = WORK.filter(([, , t]) => t === 'h').map(([k]) => val[k]), cs = WORK.filter(([, , t]) => t === 'c').map(([k]) => val[k]);
const same = hs.length && hs.every((h) => /^[0-9a-f]{64}$/.test(h) && h === hs[0]) && cs.every((c) => c && c === cs[0]);
out.push(`setup: ${setupOut || '?'}`);
out.push(`${same ? 'OK  ' : 'FAIL'} byte-identical: ${hs.length} sha256 equal (${(hs[0] || '?').slice(0, 12)}), ${cs.length} line counts equal (${cs[0] || '?'})`);
out.push(`kernel read ${MB} MB [${TAG}]: busybox dd cold ${cold == null ? '? (not root?)' : cold + ' ms'}, warm ${rate('dd_warm')}`);
out.push(`sha256 file: busybox ${rate('bb_sha_file')}; WASM ${rate('w_sha_file')}; WASM stdin<file ${rate('w_sha_stdin')}`);
out.push(`busybox cat | busybox sha256sum: ${rate('bb_pipe_bbsha')}`);
const pair = (n, b, a) => `${n}: before ${rate(b)} -> after ${rate(a)}${ms[b] && ms[a] ? ' = ' + (ms[b] / ms[a]).toFixed(2) + 'x' : ''}`;
out.push(pair('busybox cat | WASM sha256sum', 'pipe_wsha_before', 'pipe_wsha_after'));
out.push(`WASM wc -l file ${rate('w_wc_file')}; ` + pair('busybox cat | WASM wc -l', 'pipe_wc_before', 'pipe_wc_after'));
out.push(pair('WASM cat | busybox wc -l', 'wcat_before', 'wcat_after'));
out.push(pair('WASM cat | WASM sha256sum', 'ww_before', 'ww_after'));
out.push(`WRITE-GATHER reference: busybox cat | busybox dd ${rate('bb_cat_bbnull')}; WASM cat > /dev/null (read side only) ${rate('wcat_null')}`);
out.push(pair('WRITE-GATHER WASM cat > file', 'wfile_before', 'wfile_after'));
out.push(pair('WRITE-GATHER WASM cat | busybox dd', 'wpipe_before', 'wpipe_after'));
out.push(`inkcheck --step big (${MB} MB): ${inkBig || '?'}`);
out.push(`RESULT ${ok && same ? 'PASS' : 'FAIL'} (measurement, ${REPS} reps, min)`);
done(out);
process.exit(ok && same ? 0 : 1);
