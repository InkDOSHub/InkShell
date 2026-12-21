// Item DISK-WK (owner's iPhone 20/12): after reloads the boot said "data disk: not attached persistently: InvalidStateError",
// the session ran on a temporary /data and installs were lost. Also: a paste sometimes freezes. Measure first:
//  A. reload while the guest writes hard to /data (x3)        -> /data persistent after each? marker file kept?
//  B. a 2nd tab on the same page; then close the 1st and reload the 2nd -> the 2nd gets the disk back?
//  C. a new tab opens the page while the old one (writing) is closing (x2)            -> persistent?
//  D. paste (xterm paste, as the clipboard does) while the disk is busy -> ms until the shell echoes it
// One browser profile kept on disk (like Safari). usage: BROWSER=webkit|chromium node tests/disk-wk.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8191;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const ROUNDS = +(process.env.ROUNDS || 3);
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const out = []; let ok = true;
const check = (c, msg) => { out.push(`${c ? 'OK  ' : 'FAIL'} ${msg}`); if (!c) ok = false; say(`${c ? 'OK  ' : 'FAIL'} ${msg}`); };
const note = (msg) => { out.push(`     ${msg}`); say(`     ${msg}`); };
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

const URL0 = `http://localhost:${PORT}/index.html?engine=unkernel&net=0`;
const PROMPT = /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m;
const DISKMSG = /data disk[^\n]*|not attached persistently[^\n]*|another tab[^\n]*|fresh dis[^\n]*|in memory only[^\n]*/gi;
let ctx = null;
const text = (p) => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (p, re, ms) => { const t0 = Date.now(); for (;;) { let s = ''; try { s = await text(p); } catch (e) {} if (re.test(s)) return s; if (Date.now() - t0 > ms) return null; await p.waitForTimeout(250); } };
let k = 0;
const sh = async (p, cmd, ms = 60000) => {
  const id = 's' + (++k);
  await p.evaluate(() => term.clear()); await p.waitForTimeout(300);
  await p.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`);
  const s = await until(p, new RegExp('(?:^|\\n)' + id + '-END\\s*\\n'), ms);
  return { s: s || '', v: (key) => { const m = [...(s || '').matchAll(new RegExp(key + '=([^\\s$]\\S*)', 'g'))]; return m.length ? m[m.length - 1][1] : undefined; } };
};
const logs = new WeakMap();
const watch = (p) => { const l = []; logs.set(p, l); p.on('console', (m) => { const t = m.text(); if (/data disk|kwdisk|DiskInUse|InvalidState|another tab|open retry/i.test(t)) l.push(t.slice(0, 220)); }); p.on('pageerror', (e) => say('[page error] ' + e.message)); p.on('dialog', (d) => d.accept().catch(() => {})); return p; };
// boot a page: { ms, persistent, msg } (persistent = no "temporary / in another tab / not attached" line on screen or console)
const boot = async (p, how) => {
  const t0 = Date.now();
  if (how === 'reload') await p.reload(); else if (how === 'goto') await p.goto(URL0);
  await p.evaluate(() => { if (!w) $('start').click(); }).catch(() => {});
  const s = await until(p, PROMPT, 150000);
  const lines = [...new Set([...((s || '').match(DISKMSG) || []), ...(logs.get(p) || []).splice(0)])];
  const bad = lines.filter((l) => /not attached|another tab|in use|InvalidState|fresh dis|in memory only|temporary/i.test(l));
  if (s) await p.waitForTimeout(2500);
  return { ms: s ? Date.now() - t0 : null, persistent: !!s && bad.length === 0, msg: (bad.length ? bad : lines).join(' | ').slice(0, 260) };
};
const marker = async (p) => (await sh(p, 'echo M=$(cat ~/dw-marker 2>/dev/null || echo none)')).v('M');
const stats = { A: [], B: [], C: [] };

try {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'dwk-'));
  ctx = await (WK ? webkit : chromium).launchPersistentContext(prof, { viewport: { width: 1200, height: 800 } });
  let p = watch(ctx.pages()[0] || await ctx.newPage());
  let b = await boot(p, 'goto');
  check(b.ms && b.persistent, `0 first boot ${b.ms ? (b.ms / 1000).toFixed(1) + ' s' : 'no prompt'}: ${b.persistent ? 'persistent' : 'NOT persistent'} ${b.msg}`);
  await sh(p, 'echo m-42 > ~/dw-marker; sync; echo W=1');

  // A: reload during heavy writes
  for (let i = 1; i <= ROUNDS; i++) {
    await p.evaluate((t) => send(t), `dd if=/dev/urandom of=~/dw-big bs=1M count=300 2>/dev/null & sleep 1; echo writing\r`);
    await p.waitForTimeout(2500);
    b = await boot(p, 'reload');
    const m = b.ms ? await marker(p) : 'no prompt';
    stats.A.push(b.persistent && m === 'm-42');
    check(b.ms && b.persistent && m === 'm-42', `A${i} reload while writing: boot ${b.ms ? (b.ms / 1000).toFixed(1) + ' s' : 'none'}, ${b.persistent ? 'persistent' : 'NOT persistent'}, marker ${m}${b.msg ? ' (' + b.msg + ')' : ''}`);
    await sh(p, 'rm -f ~/dw-big; sync; echo W=1', 120000);
  }

  // B: second tab
  const p2 = watch(await ctx.newPage());
  b = await boot(p2, 'goto');
  note(`B1 2nd tab while the 1st runs: ${b.ms ? 'prompt' : 'no prompt'}, ${b.persistent ? 'persistent (!)' : 'temporary'}: ${b.msg}`);
  await p.close();
  b = await boot(p2, 'reload');
  const m2 = b.ms ? await marker(p2) : 'no prompt';
  stats.B.push(b.persistent && m2 === 'm-42');
  check(b.ms && b.persistent && m2 === 'm-42', `B2 1st tab closed, 2nd reloaded: ${b.persistent ? 'persistent' : 'NOT persistent'}, marker ${m2}${b.msg ? ' (' + b.msg + ')' : ''}`);
  p = p2;

  // C: close and reopen at once
  for (let i = 1; i <= 2; i++) {
    await p.evaluate((t) => send(t), `dd if=/dev/urandom of=~/dw-big bs=1M count=200 2>/dev/null & sleep 1; echo writing\r`);
    await p.waitForTimeout(2000);
    const old = p; p = watch(await ctx.newPage()); // the new page opens while the old one still holds the disk (WebKit ends a
    const g = p.goto(URL0); await p.waitForTimeout(300); await old.close(); await g; // persistent context when its last page closes)
    b = await boot(p, 'none');
    const m = b.ms ? await marker(p) : 'no prompt';
    stats.C.push(b.persistent && m === 'm-42');
    check(b.ms && b.persistent && m === 'm-42', `C${i} tab closed while writing, new tab at once: boot ${b.ms ? (b.ms / 1000).toFixed(1) + ' s' : 'none'}, ${b.persistent ? 'persistent' : 'NOT persistent'}, marker ${m}${b.msg ? ' (' + b.msg + ')' : ''}`);
    await sh(p, 'rm -f ~/dw-big; sync; echo W=1', 120000);
  }

  // D: paste while the disk is busy (and idle, to compare)
  for (const busy of [false, true]) {
    if (busy) { await p.evaluate((t) => send(t), `dd if=/dev/urandom of=~/dw-big bs=1M count=300 2>/dev/null &\r`); await p.waitForTimeout(1500); }
    await p.evaluate(() => term.clear());
    const id = 'PASTE' + (busy ? 'B' : 'I'), t0 = Date.now();
    await p.evaluate((t) => term.paste(t), `echo ${id}-$((6*7)) "${'x'.repeat(300)}"\r`);
    const s = await until(p, new RegExp(id + '-42'), 60000);
    const ms = s ? Date.now() - t0 : null;
    check(ms !== null && ms < 10000, `D paste ${busy ? 'while dd writes' : 'idle'}: ${ms === null ? 'NO echo in 60 s' : ms + ' ms to the output'}`);
    if (busy) await sh(p, 'wait; rm -f ~/dw-big; sync; echo W=1', 180000);
  }
  await sh(p, 'rm -f ~/dw-marker; echo W=1');
} catch (e) { ok = false; out.push('ERROR ' + String(e && e.message || e).slice(0, 200)); say('ERROR ' + e); }
say('\n=== SUMMARY ===');
const rate = (a) => `${a.filter(Boolean).length}/${a.length}`;
say(`[${TAG}] DISK-WK: ${ok ? 'OK' : 'FAIL'}; persistent after: reload while writing ${rate(stats.A)}, other tab closed ${rate(stats.B)}, close+reopen ${rate(stats.C)}`);
for (const l of out) say(l);
say(ok ? 'RESULT OK' : 'RESULT FAIL');
await ctx?.close().catch(() => {}); srv.close();
process.exit(ok ? 0 : 1);
