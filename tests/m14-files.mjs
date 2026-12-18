// Item M14: ☰ Files / upload / download and writing to /mnt on the unkernel engine (?engine=unkernel), per browser (BROWSER=chromium|webkit).
//   upload: a 5 MB File goes into the guest in slices (put with a File), sha256sum in the guest = the page's sha256;
//   download: ☰ Files picks the guest file, the Save link's blob has the same sha256;
//   /mnt write: an OPFS folder handle (what showDirectoryPicker gives) and /mnt/browser (the OPFS folder offered where there is no
//   picker): the guest writes a file, the page reads it back from OPFS = same bytes.
// usage: BROWSER=webkit node tests/m14-files.mjs   (repo root)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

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
}).listen(8128);

const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const browser = await (WK ? webkit : chromium).launch();
console.log((WK ? 'WebKit ' : 'Chromium ') + browser.version());
const p = await browser.newPage();
p.on('console', (m) => { if (/\[m14\]/.test(m.text())) console.log(m.text().slice(0, 300)); });
p.on('pageerror', (e) => console.log('[page error]', e.message));
const results = [];
const check = (ok, name, extra = '') => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + ' [' + TAG + ']' + (ok ? '' : '\n' + extra)); };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
const send = (t) => p.evaluate((t) => send(t), t);
async function until(re, ms) {
  const t0 = Date.now();
  for (;;) {
    const s = await text();
    if (re.test(s)) return s;
    if (Date.now() - t0 > ms) { console.log('---- terminal ----\n' + s.slice(-2000)); return null; }
    await p.waitForTimeout(250);
  }
}
const SHA = 'async (buf) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((x) => x.toString(16).padStart(2, "0")).join("")';
try {
  await p.goto('http://localhost:8128/index.html?engine=unkernel&mem=256&net=0');
  await p.evaluate(() => { if (!w) $('start').click(); });
  check(!!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000)), 'unkernel boots to a prompt');

  // 1. upload, 5 MB in slices
  const up = await p.evaluate(async (S) => {
    const sha = (0, eval)(S);
    const b = new Uint8Array(5 * 1024 * 1024 + 123);
    let x = 12345; for (let i = 0; i < b.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x >> 16; }
    const f = new File([b], 'up5.bin');
    const h = await sha(b);
    window.__putDone = 0;
    w.postMessage({ type: 'put', name: '/tmp/up5.bin', file: f });
    for (let i = 0; i < 600 && !window.__putDone; i++) await new Promise((r) => setTimeout(r, 100));
    return { sha: h, size: b.length };
  }, SHA);
  await send('sha256sum /tmp/up5.bin; stat -c "size=%s" /tmp/up5.bin; echo up-done\r');
  const s1 = await until(/size=\d+\s*\nup-done/, 60000) || '';
  check(s1.includes(up.sha + '  /tmp/up5.bin') && s1.includes('size=' + up.size), 'upload 5 MB (put with a File, 1 MiB slices): sha256sum in the guest = the page', s1.slice(-600));

  // 2. download through ☰ Files
  const dl = await p.evaluate(async (S) => {
    const sha = (0, eval)(S);
    $('down').click();
    for (let i = 0; i < 300 && !$('dl-list').children.length; i++) await new Promise((r) => setTimeout(r, 100)); // the list answer clears the picked row
    dlPick('/tmp/up5.bin', document.createElement('div'));
    let a = null;
    for (let i = 0; i < 600 && !a; i++) { await new Promise((r) => setTimeout(r, 100)); a = document.querySelector('#dl-acts a'); }
    if (!a) return { err: $('dl-acts').textContent };
    const buf = await (await fetch(a.href)).arrayBuffer();
    return { sha: await sha(buf), size: buf.byteLength, name: a.download };
  }, SHA);
  check(dl.sha === up.sha && dl.size === up.size, 'download from ☰ Files: the Save link blob = the guest file', JSON.stringify(dl));
  await p.evaluate(() => $('dl-x').click());

  // 2b. item M14b: ☰ Exportar (file and folder) and ☰ Importar
  const exp = async (path, keep = false) => p.evaluate(async ([path, S, keep]) => {
    const sha = (0, eval)(S);
    window.prompt = () => path;
    $('exp').click();
    let a = null;
    for (let i = 0; i < 600 && !a; i++) { await new Promise((r) => setTimeout(r, 100)); a = document.querySelector('#dl-acts a'); }
    if (!a) return { err: $('dl-acts').textContent };
    const buf = await (await fetch(a.href)).arrayBuffer();
    return { sha: await sha(buf), size: buf.byteLength, name: a.download, bytes: keep ? [...new Uint8Array(buf)] : undefined };
  }, [path, SHA, keep]);
  const e1 = await exp('/tmp/up5.bin');
  check(e1.sha === up.sha && e1.name === 'up5.bin', 'Exportar a file: download = the guest file', JSON.stringify(e1));
  await send('mkdir -p /tmp/exd && echo hello-export > /tmp/exd/a.txt; echo exd-ready\r');
  await until(/^exd-ready\s*$/m, 30000);
  const e2 = await exp('/tmp/exd');
  check(e2.name === 'exd.tar' && e2.size >= 1024, 'Exportar a folder: download is exd.tar', JSON.stringify(e2));
  // Import (polish 6/12): no question; the file goes into the folder open in Files (here /tmp/imp)
  await send('mkdir -p /tmp/imp; echo impdir-ready\r');
  await until(/^impdir-ready\s*$/m, 30000);
  await p.evaluate(async () => { dlReq('/tmp/imp'); for (let i = 0; i < 100 && !/\/tmp\/imp/.test($('dl-path').textContent); i++) await new Promise((r) => setTimeout(r, 100)); });
  const imp = new Uint8Array(70000); for (let i = 0; i < imp.length; i++) imp[i] = (i * 7) & 255;
  await p.evaluate(() => { window.__putDone = 0; });
  const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => $('imp').click())]);
  await fc.setFiles({ name: 'imp.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(imp) });
  await p.waitForFunction(() => window.__putDone > 0, null, { timeout: 60000 }).catch(() => {});
  await p.evaluate(() => $('dl-x').click());
  const ih = await p.evaluate(async ([a, S]) => (0, eval)(S)(new Uint8Array(a)), [[...imp], SHA]);
  await send('sha256sum /tmp/imp/imp.bin; echo imp-done\r');
  const s3 = await until(/^imp-done\s*$/m, 30000) || '';
  check(s3.includes(ih + '  /tmp/imp/imp.bin'), 'Import: the picked file lands in the folder open in Files (sha256sum = the page)', s3.slice(-500));

  // DISK-RESTORE: Import of an Export .tar unpacks it in one step. Files open at /tmp/rst (the folder the .tar was made of, like
  // a home folder): it goes back to /tmp/rst, missing files come back, a file already there is kept (tar -k), the .tar copy is removed
  await send('mkdir -p /tmp/rst/sub && echo a-old > /tmp/rst/a.txt && echo b-old > /tmp/rst/b.txt && echo c-old > /tmp/rst/sub/c.txt; echo rst-ready\r');
  await until(/^rst-ready\s*$/m, 30000);
  const e3 = await exp('/tmp/rst', true);
  await send('rm -r /tmp/rst/sub /tmp/rst/b.txt && echo a-newer > /tmp/rst/a.txt; echo rst-gone\r');
  await until(/^rst-gone\s*$/m, 30000);
  await p.evaluate(async () => { dlReq('/tmp/rst'); for (let i = 0; i < 100 && !/\/tmp\/rst/.test($('dl-path').textContent); i++) await new Promise((r) => setTimeout(r, 100)); });
  await p.evaluate(() => { window.__putDone = 0; });
  const [fc2] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => $('imp').click())]);
  await fc2.setFiles({ name: 'rst.tar', mimeType: 'application/x-tar', buffer: Buffer.from(e3.bytes || []) });
  await p.waitForFunction(() => window.__putDone > 0, null, { timeout: 60000 }).catch(() => {});
  await p.evaluate(() => $('dl-x').click());
  await send('cat /tmp/rst/a.txt /tmp/rst/b.txt /tmp/rst/sub/c.txt; ls /tmp/rst/rst.tar /tmp/rst/rst /tmp/rst.tar 2>&1 | grep -c "No such"; echo rst-done\r');
  const s5 = await until(/^rst-done\s*$/m, 30000) || '';
  check(e3.name === 'rst.tar' && /unpacked as \/tmp\/rst \(1 file already there kept as it was\)/.test(s5) && /a-newer\s*\nb-old\s*\nc-old\s*\n3\s*\nrst-done/.test(s5),
    'Import of an Export .tar: unpacked back in place in one step, the newer file kept, the .tar copy removed', s5.slice(-700));

  // 3. /mnt write: an OPFS folder handle (as showDirectoryPicker gives) and /mnt/browser
  const step = async (name, fn) => { const r = await p.evaluate(`(async () => { try { await (${fn})(); return 'ok'; } catch (e) { return e.name + ': ' + e.message; } })()`).catch((e) => 'evaluate: ' + e.message); console.log('step ' + name + ': ' + r); };
  await step('opfs', async () => { window.__pick = await (await navigator.storage.getDirectory()).getDirectoryHandle('pick', { create: true }); });
  await step('mount pick', async () => { addMount(await mountDir(window.__pick)); });
  await step('mount browser', async () => { await mountBrowserFolder(); });
  await p.waitForFunction(() => (window.__uk.mounts || []).length >= 1, null, { timeout: 30000 }).catch(() => {});
  const why = await p.evaluate(() => window.__opfsWhy);
  if (why) {
    // OPFS cannot be written here (WebKit): /mnt/browser must be read-only with a clear message, not an error
    console.log('OPFS write fails here: ' + why);
    await send('echo x > /mnt/browser/x.txt; echo ro-done\r');
    // ^...$: the echoed command line also holds "ro-done" (matching it read the screen before the answer: m14 WebKit flake)
    const s4 = await until(/^ro-done\s*$/m, 60000) || '';
    check(/read-only here; use Export \/ Import/.test(s4) && /[Rr]ead-only file system/.test(s4),
      '/mnt read-only: message in the terminal and EROFS in the guest [OPFS: ' + why + ']', s4.slice(-800));
  } else {
    await p.waitForFunction(() => (window.__uk.mounts || []).length === 2, null, { timeout: 30000 }).catch(() => {});
  await send('echo written-in-guest > /mnt/pick/w.txt; dd if=/dev/urandom of=/mnt/pick/r.bin bs=1k count=300 2>/dev/null; sha256sum /mnt/pick/r.bin; cp /mnt/pick/r.bin /mnt/browser/b.bin; sha256sum /mnt/browser/b.bin; cat /mnt/pick/w.txt; echo w-done\r');
    const s2 = await until(/written-in-guest\s*\nw-done/, 90000) || '';
    const hs = [...s2.matchAll(/([0-9a-f]{64})  \/mnt\/(?:pick\/r|browser\/b)\.bin/g)].map((m) => m[1]);
    const back = await p.evaluate(async (S) => {
      const sha = (0, eval)(S);
      const o = await navigator.storage.getDirectory();
      const rd = async (dir, n) => { const f = await (await (await o.getDirectoryHandle(dir)).getFileHandle(n)).getFile(); return { t: await f.slice(0, 20).text(), sha: await sha(await f.arrayBuffer()), size: f.size }; };
      return { w: await rd('pick', 'w.txt'), r: await rd('pick', 'r.bin'), b: await rd('mnt-browser', 'b.bin') };
    }, SHA).catch((e) => ({ err: String(e) }));
    console.log(JSON.stringify(back));
    check(hs.length === 2 && hs[0] === hs[1] && !!back.r && back.r.size === 300 * 1024 && back.r.sha === hs[0] && back.b && back.b.sha === hs[0] && back.w && back.w.t.trim() === 'written-in-guest',
      '/mnt write: the guest writes to an OPFS folder handle and /mnt/browser; read back from OPFS = same bytes', s2.slice(-800) + JSON.stringify(back));
  }
} catch (e) {
  check(false, 'test ran', String(e && e.stack || e));
}
await browser.close();
srv.close();
const pass = results.filter(Boolean).length;
console.log(`${pass}/${results.length} passed`);
process.exit(pass === results.length && results.length ? 0 : 1);
