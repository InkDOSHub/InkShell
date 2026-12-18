// item MNT-REMEMBER: a folder from showDirectoryPicker (XeOS, Chrome) is mounted again at the next start, read and written in place.
// The picker is played by an OPFS folder (the same kind of handle). usage: node tests/mnt-remember.mjs (Chromium)

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright'), pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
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
}).listen(8139);
const checks = []; let err = '';
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`); };
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'tsn-')), { viewport: { width: 1200, height: 900 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n'; return s; });
let n = 0;
async function run(cmd, ms = 60000) { // the end marker is built by the shell, so the typed line never matches it
  const k = ++n, t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo IN${k}-$((1+1))E\r`);
  let out = '';
  for (;;) { out = await screen(); if (out.includes(`IN${k}-2E`) || Date.now() - t0 > ms) break; await p.waitForTimeout(500); }
  return out.slice(0, out.indexOf(`IN${k}-2E`) < 0 ? undefined : out.indexOf(`IN${k}-2E`)); // 'clear' wiped the typed line: what is left before the marker is the output
}
await p.addInitScript(() => { window.showDirectoryPicker = async () => { const r = await navigator.storage.getDirectory(); const d = await r.getDirectoryHandle('pickme', { create: true }); const f = await (await d.getFileHandle('hello.txt', { create: true })).createWritable(); await f.write('hi from the device\n'); await f.close(); return d; }; });
// WebKit here: an OPFS folder cannot stand in for a device folder (writing back to it from the page fails), so only the
// remount (the handle kept in IndexedDB, the part XeOS depends on) is checked; the read/write lines are printed as info.
const must = (ok, what) => (WK ? console.log(`INFO ${ok ? 'ok' : 'no'} ${what}`) : check(ok, what));
const boot = async () => { await p.goto('http://localhost:8139/index.html?engine=unkernel&net=0&swap=0'); await p.evaluate(() => { if (!w) $('start').click(); }); await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 }); await p.waitForTimeout(2000); };
try {
  await boot();
  await p.evaluate(() => $('mount').click());
  await p.waitForFunction(() => mounted.has('/mnt/pickme'), null, { timeout: 30000 });
  const a = await run('cat /mnt/pickme/hello.txt; echo written here > /mnt/pickme/new.txt; sync');
  must(/hi from the device/.test(a), 'picked folder mounted and read: ' + JSON.stringify(a.trim().slice(0, 60)));
  await p.waitForTimeout(3000);
  await boot();
  await p.waitForFunction(() => mounted.has('/mnt/pickme'), null, { timeout: 30000 }).catch(() => {});
  const again = await p.evaluate(() => mounted.has('/mnt/pickme'));
  check(again, 'mounted again by itself after a reload');
  const b = await run('cat /mnt/pickme/hello.txt /mnt/pickme/new.txt');
  must(/hi from the device/.test(b) && /written here/.test(b), 'after the reload: the device file and the file written last time: ' + JSON.stringify(b.trim().slice(0, 80)));
  const inDev = await p.evaluate(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('pickme'); return (await (await d.getFileHandle('new.txt')).getFile()).text(); }).catch((e) => 'missing: ' + e);
  must(/written here/.test(inDev), 'the written file is in the device folder itself: ' + JSON.stringify(inDev.trim()));
} catch (e) { err = String(e).slice(0, 300); }
const ok = !err && checks.length === (WK ? 1 : 4) && checks.every((c) => c.ok);
console.log(['=== SUMMARY ===', `${ok ? 'OK  ' : 'FAIL'} MNT-REMEMBER ${TAG}`, ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`), ...(err ? ['FAIL error: ' + err] : [])].join('\n'));
await ctx.close(); srv.close(); process.exit(ok ? 0 : 1);
