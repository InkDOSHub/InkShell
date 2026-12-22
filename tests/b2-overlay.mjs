// B2/B3 in WebKit (the iPad engine, no showDirectoryPicker): a file-list mount gets the writable overlay (mnt-fs.js overlayFs,
// IndexedDB extents): write (append), new file, delete, read back, ls, changes(), blobOf(), the Save changes dialog.
// usage: BROWSER=webkit node tests/b2-overlay.mjs   (repo root; GitHub Actions only)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8125);
const WK = process.env.BROWSER === 'webkit';
const browser = await (WK ? webkit : chromium).launch();
const tag = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
p.on('pageerror', (e) => console.log('[page error]', e.message));
const names = []; let bad = 0;
const check = (ok, n, extra = '') => { names.push((ok ? 'OK   ' : 'FAIL ') + n); if (!ok) { bad++; console.log('FAIL ' + n + '\n' + extra); } };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return true; if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + s.slice(-1500)); return false; } await p.waitForTimeout(250); } };
let ov = {}, listed = '';
try {
  await p.goto('http://localhost:8125/index.html?engine=unkernel');
  await p.evaluate(() => { if (!w) $('start').click(); });
  check(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000), 'unkernel boots to a prompt');
  await p.evaluate(() => {
    const src = [{ path: 'ovl/a.txt', file: new File(['one\n'], 'a.txt') }, { path: 'ovl/b.txt', file: new File(['bee\n'], 'b.txt') }];
    addMount({ root: '/mnt/ovl', dir: null, src, files: new Map(src.map((x) => ['/mnt/' + x.path, x.file])), list: '', ro: false, overlay: true }); // files: as mountFiles() fills it
  });
  await p.waitForFunction(() => ((window.__uk || {}).mounts || []).includes('/mnt/ovl'), null, { timeout: 60000 }).catch(() => {});
  await p.evaluate(() => send('echo two >> /mnt/ovl/a.txt; echo new > /mnt/ovl/c.txt; rm /mnt/ovl/b.txt; sync; sleep 1; cat /mnt/ovl/a.txt /mnt/ovl/c.txt; ls /mnt/ovl | tr "\\n" " "; echo ovl-done\r'));
  check(await until(/one\s*\ntwo\s*\nnew\s*\na\.txt c\.txt\s*ovl-done/, 90000), 'overlay: append, new file, delete, read back, ls');
  ov = await p.evaluate(async () => { const fs = window.__uk.overlays['/mnt/ovl']; return { ch: fs.changes().map((c) => c.kind + ' ' + c.path), a: await (await fs.blobOf('/a.txt')).text(), store: fs.storage() }; });
  check(JSON.stringify(ov.ch) === JSON.stringify(['modified /a.txt', 'deleted /b.txt', 'new /c.txt']) && ov.a === 'one\ntwo\n', 'changes() + blobOf() (storage: ' + ov.store + ')', JSON.stringify(ov));
  // FILES-EDITED: the Files window (Save / Share / View) gives the file as Linux sees it now, not the one that was picked
  const pick = (f) => p.evaluate(async (f) => {
    let got = null; const ready = dlReady; dlReady = (path, file, nm) => { if (path === f) got = file; return ready(path, file, nm); };
    try { dlPick(f, document.createElement('div')); for (let i = 0; i < 100 && !got; i++) await new Promise((r) => setTimeout(r, 100)); return got ? await got.text() : 'nothing in 10 s'; } finally { dlReady = ready; }
  }, f);
  const edited = await pick('/mnt/ovl/a.txt'), fresh = await pick('/mnt/ovl/c.txt');
  check(edited === 'one\ntwo\n' && fresh === 'new\n', 'Files window: an edited and a new file of the mounted folder', JSON.stringify({ edited, fresh }));
  await p.evaluate(() => send('echo three >> /mnt/ovl/a.txt; echo nosync-$((1+1))\r')); await until(/nosync-2/, 30000); // no sync: read right after the program ends
  const now = await pick('/mnt/ovl/a.txt');
  check(now === 'one\ntwo\nthree\n', 'Files window: right after a write, without sync', JSON.stringify(now));
  await p.evaluate(() => document.getElementById('msave').click());
  listed = await p.evaluate(() => (document.getElementById('msave-list') || {}).textContent || '');
  check(/modified\s+\/mnt\/ovl\/a\.txt/.test(listed) && /new\s+\/mnt\/ovl\/c\.txt/.test(listed) && /deleted\s+\/mnt\/ovl\/b\.txt/.test(listed), 'Save changes lists the changes', listed);
} catch (e) { check(false, 'test ran', String(e && e.stack || e)); }
const summary = '=== SUMMARY ===\n' + names.join('\n') + `\n${names.length - bad}/${names.length} passed ${tag}; overlay storage: ${ov.store || '?'}`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + summary + '\n```\n');
await browser.close(); srv.close();
process.exit(bad ? 1 : 0);
