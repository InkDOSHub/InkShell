// ERASE: Settings > Erase leaves nothing of the old Linux on the device (disk, saved session), and says so when it cannot.
// usage: BROWSER=webkit node tests/erase.mjs   (repo root; about 40 s)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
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
// a profile on disk: WebKit's private contexts have no OPFS, so no saved disk and no saved session
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'erase-')), browser = await (WK ? webkit : chromium).launchPersistentContext(prof);
const p = browser.pages()[0] || await browser.newPage(); p.on('dialog', (d) => d.accept());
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
// ERASE-MNT: the changes Linux made in mounted folders (mnt-fs.js overlayFs), 64 KB pieces in IndexedDB
const mount = async () => { await p.evaluate(() => { const src = [{ path: 'ovl/a.txt', file: new File(['one\n'], 'a.txt') }]; addMount({ root: '/mnt/ovl', dir: null, src, files: new Map(src.map((x) => ['/mnt/' + x.path, x.file])), list: '', ro: false, overlay: true }); }); await p.waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/ovl'), null, { timeout: 60000 }); };
const pieces = (page = p) => page.evaluate(async () => { if (!(await indexedDB.databases()).some((d) => d.name === 'inkshell-mnt-overlay')) return []; const d = await new Promise((ok, no) => { const r = indexedDB.open('inkshell-mnt-overlay'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); try { return await new Promise((ok, no) => { const r = d.transaction('ext').objectStore('ext').getAllKeys(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); } finally { d.close(); } });
const clean = (msg) => /erased/i.test(msg) && !/\bnot\b/i.test(msg);
const opfs = () => p.evaluate(async () => { const o = []; const t = await navigator.storage.getDirectory(); for await (const [n, h] of t.entries()) { o.push(n); if (n === 'kwdisk') for await (const k of h.keys()) o.push('kwdisk/' + k); } return o; });
try {
  await p.goto(`http://localhost:${PORT}/index.html`); await boot();
  await sh('echo keep > /data/marker; sync'); await p.evaluate(() => window.__uk.vm.sync());
  await mount(); await sh('echo private >> /mnt/ovl/a.txt; dd if=/dev/zero of=/mnt/ovl/big bs=1M count=3 2>/dev/null; sync'); const n0 = (await pieces()).length; check(n0 > 1, `changes of a mounted folder are in this browser first: ${n0} pieces`);
  const saved = await save(); check(saved.r === 'saved' && saved.mb > 1, `a real session is saved first: ${saved.mb} MB of the old Linux's memory`, JSON.stringify(saved));
  let msg = await erase(), left = await opfs();
  check(!left.includes('inkshell-snap'), 'Erase deletes the saved session too', 'left: ' + left.join(', '));
  check(clean(msg) && !left.includes('kwdisk/kwdata-v1'), 'the disk is gone and the page says so', msg + ' | left: ' + left.join(', '));
  const n1 = (await pieces()).length; check(n1 === 0, 'the changes of the mounted folder are gone too', n1 + ' pieces left');
  await p.reload(); await boot();
  // Erase in the middle of a big write to the folder: pieces still on their way must not come back
  await mount(); p.evaluate(() => { window.__uk.vm.exec('/bin/busybox', ['sh', '-c', 'dd if=/dev/zero of=/mnt/ovl/big bs=1M count=200; sync'], { user: 'root' }).catch(() => {}); }).catch(() => {});
  let mid = 0; for (let i = 0; i < 200 && mid < 20; i++) { await p.waitForTimeout(50); mid = (await pieces()).length; }
  msg = await erase(); const e1 = (await pieces()).length; await p.waitForTimeout(3000); const e2 = (await pieces()).length;
  check(mid >= 20 && clean(msg) && e1 === 0 && e2 === 0, `Erase during a write to the folder (${mid} pieces so far) leaves none`, `${msg} | ${e1} left, ${e2} after 3 s`);
  // another tab that still uses its folder keeps its changes, and the page says so
  const tab2 = await browser.newPage(); await tab2.goto(`http://localhost:${PORT}/docs/`).catch(() => {});
  await tab2.evaluate(async () => {
    const s = String(Date.now()).padStart(13, '0') + ':tab2xx'; await new Promise((ok) => { navigator.locks.request('inkshell-mnt-' + s, () => { ok(); return new Promise(() => {}); }); });
    const d = await new Promise((ok, no) => { const r = indexedDB.open('inkshell-mnt-overlay', 1); r.onupgradeneeded = () => r.result.createObjectStore('ext'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); window.__d = d; // stays open, as in mnt-fs.js
    await new Promise((ok, no) => { const t = d.transaction('ext', 'readwrite'); t.objectStore('ext').put(new Uint8Array(9), s + ':o1:0'); t.oncomplete = ok; t.onabort = no; });
  });
  msg = await erase(); const t1 = await pieces(); check(t1.length === 1 && !clean(msg) && /another InkShell tab has a folder open/.test(msg), 'a folder in use in another tab keeps its changes, and the page says so', `${msg} | ${t1.length} pieces`);
  await tab2.close(); await p.waitForTimeout(500); msg = await erase(); const t2 = (await pieces()).length; check(t2 === 0 && clean(msg), 'Erase again, once that tab is closed, works', `${msg} | ${t2} pieces`);
  // the browser fails to open the database (iOS can lose the connection): once is tried again, always is reported
  await p.reload(); await boot(); await mount(); await sh('echo more >> /mnt/ovl/a.txt; sync'); const b0 = (await pieces()).length;
  const fail = (n) => p.evaluate((n) => { const o = window.__open = window.__open || IDBFactory.prototype.open; IDBFactory.prototype.open = function (name, v) { if (name !== 'inkshell-mnt-overlay' || v === undefined || n-- <= 0) return o.call(this, name, v); const r = {}; setTimeout(() => { r.error = new DOMException('connection lost (test)', 'UnknownError'); r.onerror && r.onerror(); }); return r; }; }, n);
  await fail(1e9); msg = await erase(); const b1 = (await pieces()).length; check(b0 > 0 && b1 === b0 && !clean(msg), `the browser refuses to open the changes (${b0} pieces): the page does not say "erased"`, `${msg} | ${b1} pieces`);
  await fail(1); msg = await erase(); const b2 = (await pieces()).length; check(b2 === 0 && clean(msg), 'one failed try is tried again', `${msg} | ${b2} pieces`);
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
  // a private window: the browser gives no OPFS at all, so nothing is left and nothing is "still open"
  await p.evaluate(() => { StorageManager.prototype.getDirectory = () => Promise.reject(new DOMException('no OPFS here', 'UnknownError')); });
  msg = await erase(); check(clean(msg), 'without OPFS (private window) nothing is reported as left', msg);
  // the same in a real private context of this browser
  const priv = await (WK ? webkit : chromium).launch(), q = await (await priv.newContext()).newPage(); q.on('dialog', (d) => d.accept());
  await q.goto(`http://localhost:${PORT}/index.html`); await q.waitForFunction(() => document.getElementById('erase').onclick, null, { timeout: 30000 });
  const has = await q.evaluate(async () => { try { await navigator.storage.getDirectory(); return 'OPFS works'; } catch (e) { return 'OPFS: ' + e.name; } });
  await q.evaluate(() => { document.getElementById('data-text').textContent = ''; document.getElementById('erase').click(); }); await q.waitForFunction(() => document.getElementById('data-text').textContent, null, { timeout: 20000 });
  msg = await q.evaluate(() => document.getElementById('data-text').textContent); check(clean(msg), `a real private context (${has}): the same`, msg); await priv.close();
} catch (e) { check(false, 'test ran', String(e && e.stack || e)); }
const bad = res.filter((x) => !x).length, sum = `=== SUMMARY ===\n${bad ? 'FAIL' : 'OK'} erase: ${res.length - bad}/${res.length} ${tag}`;
console.log(sum); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await browser.close(); srv.close(); process.exit(bad ? 1 : 0);
