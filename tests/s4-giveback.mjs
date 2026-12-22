import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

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
}).listen(8134);
const BASE = 'http://localhost:8134/index.html';
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const T0 = Date.now(), say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');


// a persistent profile (OPFS needs one in Playwright WebKit)
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 's4-')), { viewport: { width: 1400, height: 900 } });
let p = ctx.pages()[0] || await ctx.newPage();
const lim = (pr, ms, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms))]);
const text = () => lim(p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }), 30000, 'read the terminal').then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-1500)); return null; } await p.waitForTimeout(250); } };
let seq = 0;
const sh = async (cmd, ms = 60000) => {
  const id = ++seq; await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `${cmd}; echo S4E${id}$((1+1))\r`);
  const s = await until(new RegExp(`^S4E${id}2\\s*$`, 'm'), ms);
  return s == null ? '' : s.slice(0, s.search(new RegExp(`^S4E${id}2`, 'm'))).replace(/\s+/g, ' ');
};
const usage = async (pg) => Math.round((await lim(pg.evaluate(async () => (await navigator.storage.estimate()).usage || 0), 30000, 'estimate')) / 1048576);
const files = (pg) => lim(pg.evaluate(async () => {
  let n = 0, b = 0, bad = 0, sw = 0; // S4-FLAKY: sw = bytes of the swap disks alone (kwdisk/inkswap*); the rest is /data, which grows
  const walk = async (d, at) => { for await (const [k, h] of d.entries()) { const p = at + '/' + k; if (h.kind === 'directory') await walk(h, p); else { n++; try { const z = (await h.getFile()).size; b += z; if (/^\/kwdisk\/inkswap/.test(p)) sw += z; } catch (e) { bad++; } } } };
  try { await walk(await navigator.storage.getDirectory(), ''); } catch (e) {}
  return { n, mb: Math.round(b / 1048576), swapMb: Math.round(sw / 1048576), text: `${n} files, ${Math.round(b / 1048576)} MB read (swap ${Math.round(sw / 1048576)} MB), ${bad} unreadable` };
}), 60000, 'walk');
const MT = process.env.MEMTEST || '600M';
const R = { mb: {}, memtest: [], boot: [] }; let err = '';
async function boot(tag, extra = '') {
  const t0 = Date.now();
  await lim(p.goto(BASE + '?engine=unkernel&mem=384' + (process.env.S4_EXTRA || '') + extra), 60000, 'load');
  await lim(p.evaluate(() => { if (!w) $('start').click(); }), 30000, 'start');
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt (' + tag + ')');
  const ms = Date.now() - t0; R.boot.push(ms);
  R['machine_' + tag] = ((/Machine:[^\n]*/.exec(await text()) || [''])[0]).replace(/\s+/g, ' ').slice(0, 200); // item S4-FLAKY: the swap size this boot got
  say(`[${TAG}] boot ${tag}: ${ms} ms; ${R['machine_' + tag]}`);
  let st = '';
  for (let i = 0; i < 20 && !/swap on|no swap/.test(st); i++) { st = await sh('cat /run/inksoc-swap 2>/dev/null; echo .', 30000); if (!/swap on|no swap/.test(st)) await p.waitForTimeout(3000); }
  R['swap_' + tag] = (/swap on[^)]*\)|no swap[^\n]*/.exec(st) || ['?'])[0];
}
async function memtest(tag, ms = 900000, size = MT) {
  const mt = await sh(`memtest ${size} 2>&1 | tail -n 3; echo RC=$?`, ms);
  const ok = /memtest OK/.test(mt); R.memtest.push(ok); if (tag === 'second') R.mt2 = mt; say(`[${TAG}] memtest ${MT} ${tag}: ${ok ? 'OK' : 'FAIL ' + mt.slice(-150)}`);
}
try {
  await p.goto(BASE); R.mb.before = await usage(p); say(`[${TAG}] usage before boot ${R.mb.before} MB`);
  await boot('first');
  R.mb.booted = await usage(p); say(`[${TAG}] usage after boot ${R.mb.booted} MB`);
  await memtest('first');
  R.mb.afterMemtest = await usage(p); say(`[${TAG}] usage after memtest ${R.mb.afterMemtest} MB`);
  // the page closes (pagehide) and another tab of the same origin looks at the storage BEFORE any new boot
  const q = await ctx.newPage(); await q.goto(BASE);
  await p.close(); await q.waitForTimeout(4000);
  R.mb.afterClose = await usage(q); say(`[${TAG}] usage after closing the page (no new boot) ${R.mb.afterClose} MB; OPFS: ${(R.f1 = await files(q)).text}`);
  p = q;
  await boot('second'); // the boot of the next session also cleans
  R.mb.afterReload = await usage(p); say(`[${TAG}] usage after second boot ${R.mb.afterReload} MB; OPFS: ${(R.f2 = await files(p)).text}`);
  // S4-FLAKY: on a reload WebKit's estimate() still counts the deleted swap files, and the CI quota is 1 GB (512 MB kept for /data), so
  // the second boot may get a smaller swap disk (184-232 MB in 4 of 12 red runs, 296-352 MB in green ones); memtest 600M then cannot
  // fit. "Swap still works" is checked with a size that fits the swap this boot got and still needs swap: guest RAM free
  // (~250 MB) + 80% of that swap, at most MT.
  const sw2 = +((/swap (\d+) MB/.exec(R.machine_second || '') || [])[1] || 0), mtFull = parseInt(MT, 10) || 600;
  R.mt2Size = sw2 && sw2 < 320 ? Math.min(mtFull, Math.round((250 + sw2 * 0.8) / 8) * 8) + 'M' : MT;
  if (/swap on/.test(R.swap_second || '')) await memtest('second', 300000, R.mt2Size); else { R.memtest.push(false); say(`[${TAG}] memtest second skipped: ${R.swap_second}`); }
  R.mb.afterMemtest2 = await usage(p);
  // item SWAP-SHRINK: a session killed without pagehide (iPad/XeOS) leaves its swap files; the next boot with the swap disk OFF
  // must remove them too. Plant a 200 MB leftover kwdisk/inkswap3, then boot with ?swapdisk=0.
  const r = await ctx.newPage(); await r.goto(BASE); await p.close(); p = r;
  // item S4-FLAKY: the closed page's swap files go away on pagehide, a moment later; planting before that ran into the 1 GB
  // test quota (102-117 MB of the 200 MB written, failing SWAP-SHRINK in 2 of 6 red runs). Wait for them, then count what was planted.
  for (let i = 0; i < 30 && (R.f2b = await files(p)).mb >= 40; i++) await p.waitForTimeout(1000);
  say(`[${TAG}] before planting: ${R.f2b.text}`);
  await lim(p.evaluate(async () => {
    const kw = await (await navigator.storage.getDirectory()).getDirectoryHandle('kwdisk', { create: true });
    const d = await kw.getDirectoryHandle('inkswap3', { create: true });
    const w = await (await d.getFileHandle('leftover', { create: true })).createWritable();
    const chunk = new Uint8Array(8 << 20).fill(7); for (let i = 0; i < 25; i++) await w.write(chunk); await w.close();
  }), 120000, 'plant leftover');
  R.f3 = await files(p); say(`[${TAG}] planted leftover: ${R.f3.text}`);
  await boot('swapoff', '&swapdisk=0');
  R.f4 = await files(p);
  R.left = await lim(p.evaluate(async () => { try { const kw = await (await navigator.storage.getDirectory()).getDirectoryHandle('kwdisk'); await (await kw.getDirectoryHandle('inkswap3')).getFileHandle('leftover'); return true; } catch (e) { return false; } }), 30000, 'leftover check'); R.offMsg = /old swap files removed: \d+ MB/.exec(await text()) || null;
  say(`[${TAG}] after boot with swap disk off: ${R.f4.text}; message: ${R.offMsg && R.offMsg[0]}`);
} catch (e) { err = String(e && e.message || e); say('ERROR ' + (e && e.stack || e)); }
await ctx.close().catch(() => {});
const m = R.mb, big = m.afterMemtest != null && m.booted != null ? m.afterMemtest - m.booted : null;
// < 40 MB: the rest of OPFS is the data disk, which grew past 20 MB with the default WASM tools (WASM-DEFAULT2); the 200 MB leftover must be gone.
const planted = R.f3 && R.f2b ? R.f3.mb - R.f2b.mb : 0;
// the planted file itself must be gone (OPFS totals also move with /data: 214 -> 27 MB was a pass that missed a 190 MB sum)
// S4-FLAKY: the swap files alone must be gone; the whole OPFS (< 40 MB) failed 6 of 12 red runs with the leftover gone and /data at 40-49 MB
const shrink = R.f3 && R.f4 && planted >= 190 && R.f4.swapMb < 2 && R.left === false;
const pass = !err && R.memtest.length === 2 && R.memtest.every(Boolean) && big > 100 && R.f1 && R.f1.swapMb < 2 && /swap on/.test(R.swap_second || '') && shrink;
const sum = [
  `[${TAG}] ${pass ? 'OK' : 'FAIL'} S4 swap give-back, memtest ${MT} on 384 MB guest RAM (${process.env.S4_EXTRA ? 'data in IndexedDB' : 'data default'})${err ? ': ' + err.slice(0, 120) : ''}`,
  `[${TAG}] swap first: ${R.swap_first || '?'}; second: ${R.swap_second || '?'}; memtest second: ${(R.mt2 || '').slice(-140)}`,
  `[${TAG}] storage usage MB: before boot ${m.before}, after boot ${m.booted}, after memtest ${m.afterMemtest} (+${big}), after closing page (no boot) ${m.afterClose}, after reload+boot ${m.afterReload}, after 2nd memtest ${m.afterMemtest2}`,
  `[${TAG}] ${R.memtest[0] ? 'OK' : 'FAIL'} memtest first; ${R.memtest[1] ? 'OK' : 'FAIL'} memtest ${R.mt2Size || MT} after reload (swap still works)`,
  `[${TAG}] boot ms: first ${R.boot[0]}, second ${R.boot[1]}`,
  `[${TAG}] second boot: ${R.machine_second || '?'}`,
  `[${TAG}] OPFS after close: ${R.f1 && R.f1.text}; after 2nd boot: ${R.f2 && R.f2.text}`,
  `[${TAG}] guest: ${R.swap_first}; ${R.swap_second}`,
  `[${TAG}] ${big > 100 ? 'OK' : 'FAIL'} swap disk was really used (+${big} MB)`,
  `[${TAG}] ${R.f1 && R.f1.swapMb < 2 ? 'OK' : 'FAIL'} swap files gone after closing the page (swap ${R.f1 && R.f1.swapMb} MB of OPFS ${R.f1 && R.f1.mb} MB; estimate().usage may lag in WebKit)`,
  `[${TAG}] ${shrink ? 'OK' : 'FAIL'} SWAP-SHRINK: leftover swap files removed by a boot with the swap disk OFF (planted ${planted} MB, ${R.left === false ? 'gone' : 'still there'}; OPFS ${R.f3 && R.f3.mb} -> ${R.f4 && R.f4.mb} MB, swap ${R.f3 && R.f3.swapMb} -> ${R.f4 && R.f4.swapMb} MB; ${R.offMsg ? R.offMsg[0] : 'no message'})`,
  ...(err ? [`[${TAG}] ERROR: ${err.slice(0, 300)}`] : []),
].join('\n');
fs.writeFileSync('s4-summary.txt', sum + '\n');
say('=== SUMMARY ===\n' + sum);
srv.close();
process.exit(pass ? 0 : 1);
