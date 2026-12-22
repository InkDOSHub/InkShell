// ERASE: Settings > Erase leaves nothing of the old Linux on the device (disk, saved session), and says so when it cannot.
// usage: BROWSER=webkit node tests/erase.mjs   (repo root; about 30 s)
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
// a real saved session, as the page makes it when it leaves the screen
const save = () => p.evaluate(async () => { const r = await window.__uk.snapSave(); let mb = 0; try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('inkshell-snap'); mb = Math.round((await (await d.getFileHandle('snap.bin')).getFile()).size / 1048576); } catch (e) {} return { r, mb, snap: window.__uk.snap }; });
const hold = (dir, sub, file) => p.evaluate(([dir, sub, file]) => new Promise((ok, no) => { // a file kept open, as another tab does
  const src = `(async () => { let k = await (await navigator.storage.getDirectory()).getDirectoryHandle('${dir}', { create: true }); if ('${sub}') k = await k.getDirectoryHandle('${sub}', { create: true }); self.h = await (await k.getFileHandle('${file}', { create: true })).createSyncAccessHandle(); postMessage('held'); })().catch((e) => postMessage(String(e)));`;
  window.__hold = new Worker(URL.createObjectURL(new Blob([src]))); window.__hold.onmessage = (e) => (e.data === 'held' ? ok() : no(new Error(e.data)));
}), [dir, sub, file]);
const clean = (msg) => /erased/i.test(msg) && !/\bnot\b/i.test(msg);
const opfs = () => p.evaluate(async () => { const o = []; const t = await navigator.storage.getDirectory(); for await (const [n, h] of t.entries()) { o.push(n); if (n === 'kwdisk') for await (const k of h.keys()) o.push('kwdisk/' + k); } return o; });
try {
  await p.goto(`http://localhost:${PORT}/index.html`); await boot();
  await sh('echo keep > /data/marker; sync'); await p.evaluate(() => window.__uk.vm.sync());
  const saved = await save(); check(saved.r === 'saved' && saved.mb > 1, `a real session is saved first: ${saved.mb} MB of the old Linux's memory`, JSON.stringify(saved));
  let msg = await erase(), left = await opfs();
  check(!left.includes('inkshell-snap'), 'Erase deletes the saved session too', 'left: ' + left.join(', '));
  check(clean(msg) && !left.includes('kwdisk/kwdata-v1'), 'the disk is gone and the page says so', msg + ' | left: ' + left.join(', '));
  await p.reload(); await boot();
  const m = await sh('cat /data/marker 2>&1'); check(/No such file/.test(m) && !await p.evaluate(() => window.__uk.restoring), 'the next start is a clean Linux, nothing to continue', m);
  // Erase pressed while the session is being saved: the save must not come back after it
  await p.evaluate(() => { window.__uk.snapSave(); }); await p.waitForTimeout(+process.env.MID || 150);
  msg = await erase(); await p.waitForTimeout(3000); left = await opfs();
  check(clean(msg) && !left.includes('inkshell-snap'), 'Erase during a save leaves no saved session', msg + ' | left: ' + left.join(', '));
  // a file still held: the browser may refuse to delete it, then the page must not say "erased"
  for (const [what, dir, sub, file] of [['disk', 'kwdisk', 'kwdata-v1', 'held'], ['saved session', 'inkshell-snap', '', 'snap.bin']]) {
    const name = sub ? dir + '/' + sub : dir;
    await hold(dir, sub, file); msg = await erase(); left = await opfs(); const there = left.includes(name);
    check(there ? !clean(msg) : clean(msg), `a ${what} that is held open is reported (${there ? 'this browser refused' : 'this browser deleted it anyway'})`, msg + ' | left: ' + left.join(', '));
    await p.evaluate(() => window.__hold.terminate()); await p.waitForTimeout(500);
    msg = await erase(); left = await opfs();
    check(clean(msg) && !left.includes(name), `Erase again, once the ${what} is free, works`, msg + ' | left: ' + left.join(', '));
  }
} catch (e) { check(false, 'test ran', String(e && e.stack || e)); }
const bad = res.filter((x) => !x).length, sum = `=== SUMMARY ===\n${bad ? 'FAIL' : 'OK'} erase: ${res.length - bad}/${res.length} ${tag}`;
console.log(sum); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await browser.close(); srv.close(); process.exit(bad ? 1 : 0);
