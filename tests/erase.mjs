// ERASE: Settings > Erase leaves nothing of the old Linux on the device (disk, saved session), and says so when it cannot.
// usage: BROWSER=webkit node tests/erase.mjs   (repo root; about 15 s)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const root = process.cwd(), WK = process.env.BROWSER === 'webkit', PORT = +process.env.PORT || 8128, tag = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (m) { const a = +m[1], b = m[2] ? Math.min(+m[2], size - 1) : size - 1; res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); fs.createReadStream(p, { start: a, end: b }).pipe(res); } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);
const browser = await (WK ? webkit : chromium).launch();
const p = await (await browser.newContext()).newPage(); p.on('dialog', (d) => d.accept());
const res = []; const check = (ok, name, extra = '') => { res.push(!!ok); console.log((ok ? 'OK   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + extra)); };
const boot = async () => { await p.evaluate(() => { if (!w) document.getElementById('start').click(); }); await p.waitForFunction(() => (window.__uk || {}).vm && window.__uk.wasi === 'ready', null, { timeout: 90000 }); };
const sh = (c) => p.evaluate(async (c) => { const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root' }); return (r.stdout + r.stderr).trim(); }, c);
const erase = async () => { await p.evaluate(() => { document.getElementById('data-text').textContent = ''; document.getElementById('erase').click(); }); await p.waitForFunction(() => document.getElementById('data-text').textContent, null, { timeout: 20000 }); return p.evaluate(() => document.getElementById('data-text').textContent); };
const opfs = () => p.evaluate(async () => { const o = []; const t = await navigator.storage.getDirectory(); for await (const [n, h] of t.entries()) { o.push(n); if (n === 'kwdisk') for await (const k of h.keys()) o.push('kwdisk/' + k); } return o; });
try {
  await p.goto(`http://localhost:${PORT}/index.html`); await boot();
  await sh('echo keep > /data/marker; sync'); await p.evaluate(() => window.__uk.vm.sync());
  await p.evaluate(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('inkshell-snap', { create: true }); await d.getFileHandle('snap.bin', { create: true }); }); // a saved session (memory of the old Linux)
  let msg = await erase(), left = await opfs();
  check(!left.includes('inkshell-snap'), 'Erase deletes the saved session too', 'left: ' + left.join(', '));
  check(/erased/.test(msg) && !left.includes('kwdisk/kwdata-v1'), 'the disk is gone and the page says so', msg + ' | left: ' + left.join(', '));
  await p.reload(); await boot();
  const m = await sh('cat /data/marker 2>&1'); check(/No such file/.test(m), 'the next start is a clean Linux', m);
  // a disk file still held (another tab): the browser refuses to delete it
  await p.evaluate(() => { if (w) { w.terminate(); w = null; } });
  await p.evaluate(() => new Promise((ok, no) => {
    const src = `(async () => { const k = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('kwdisk', { create: true })).getDirectoryHandle('kwdata-v1', { create: true }); self.h = await (await k.getFileHandle('held', { create: true })).createSyncAccessHandle(); postMessage('held'); })().catch((e) => postMessage(String(e)));`;
    window.__hold = new Worker(URL.createObjectURL(new Blob([src]))); window.__hold.onmessage = (e) => (e.data === 'held' ? ok() : no(new Error(e.data)));
  }));
  msg = await erase(); left = await opfs();
  check(left.includes('kwdisk/kwdata-v1') ? /not erased/i.test(msg) : /erased/.test(msg), 'a disk that could not be deleted is reported (' + (left.includes('kwdisk/kwdata-v1') ? 'this browser refused' : 'this browser deleted it anyway') + ')', msg);
  await p.evaluate(() => window.__hold.terminate()); await p.waitForTimeout(500);
  msg = await erase(); left = await opfs();
  check(!left.includes('kwdisk/kwdata-v1') && /erased/.test(msg) && !/not erased/i.test(msg), 'Erase again, once it is free, works', msg + ' | left: ' + left.join(', '));
} catch (e) { check(false, 'test ran', String(e && e.stack || e)); }
const bad = res.filter((x) => !x).length, sum = `=== SUMMARY ===\n${bad ? 'FAIL' : 'OK'} erase: ${res.length - bad}/${res.length} ${tag}`;
console.log(sum); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await browser.close(); srv.close(); process.exit(bad ? 1 : 0);
