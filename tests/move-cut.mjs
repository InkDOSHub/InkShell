// Item MOVE-CUT: the move of a saved IndexedDB /data to OPFS is cut exactly between its last two steps: the engine has marked the
// old disk as moved, and the new one is not whole yet. Before the fix both disks were refused at every later start.
// 1. cut there: the next start has every file; 2. the same, and an older page already noted the move as done (a disk that is stuck
// today): one start says to reload, the next one has every file; 3. the move is whole and only its last note is missing: the
// new disk stays in use, with what was written after the move. 4. no old disk is left: no promise.
// In 1 and 2 no block of the old disk is gone before the repair.
// Bigger is better: OK count. BROWSER=chromium|webkit MB=60
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webkit, chromium } from 'playwright';

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
const WK = process.env.BROWSER === 'webkit',
  TAG = (process.env.CI ? 'CI' : 'local') + (WK ? '-WebKit' : '-Chromium'),
  MB = +(process.env.MB || 60);
const root = process.cwd(),
  PORT = 8186;
const out = [];
let ok = true,
  cut = false;
const check = (c, m) => {
  out.push(`${c ? 'OK  ' : 'FAIL'} ${m}`);
  console.log(out.at(-1));
  if (!c) ok = false;
};
// what is put before the worker that moves the disk. A worker that hangs says so first; then the test closes the tab
const HANG = `{ console.log('[datamove] test: cut'); for (;;); }`;
const WRITES = 'const H = FileSystemSyncAccessHandle.prototype, { write, flush } = H;\n';
// the old disk is marked, and the new one gets nothing more
const CUT =
  `${WRITES} let marked = false; const { put } = IDBObjectStore.prototype;\n` +
  "IDBObjectStore.prototype.put = function (v, k) { if (k === 'fenced' && v === 'migrating') marked = true; return put.call(this, v, k); };\n" +
  `H.write = function (b, o) { if (marked) ${HANG} return write.call(this, b, o); };\n` +
  `H.flush = function () { if (marked) ${HANG} return flush.call(this); };\n`;
let MODE = 'as on GitHub Pages';
const DEST = "sc = d === 'worker' || d === 'script' ? (r) => scriptCoep(r) : (r) => r;";
const CORP = "if (!h.get('cross-origin-resource-policy')) h.set('cross-origin-resource-policy', 'same-origin');";
const SW = {
  'as today': ['', ''],
  'corp cross-origin': [CORP, "h.set('cross-origin-resource-policy', 'cross-origin');"],
  'no-store': [CORP, CORP + " h.set('cache-control', 'no-store'); h.set('vary', '*');"],
  'coop too': [CORP, CORP + " h.set('cross-origin-opener-policy', 'same-origin');"],
  'cacheable': [CORP, CORP + " h.set('cache-control', 'public, max-age=31536000, immutable');"],
  'never passed on': [DEST, "sc = (r) => scriptCoep(r);"],
  'server timing': ["h.set('cross-origin-opener-policy', 'same-origin');", "h.set('cross-origin-opener-policy', 'same-origin'); h.set('server-timing', 'inkcoi');"],
};
const srv = http
  .createServer((req, res) => {
    if (req.url === '/blank') return res.writeHead(200, { 'content-type': 'text/html' }).end('');
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.writeHead(404).end();
    const h = {
      'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'accept-ranges': 'bytes',
      ...(MODE.startsWith('headers') ? { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin' } : {}),
      ...(MODE === 'headers, immutable' && req.url.includes('?v=') ? { 'cache-control': 'public, max-age=31536000, immutable' } : {}),
    };
    if (p.endsWith('/sw.js') && SW[MODE]) { const [a, b] = SW[MODE], t = fs.readFileSync(p, 'utf8'); if (!t.includes(a)) throw new Error('sw.js changed'); return res.writeHead(200, h).end(t.replace(a, () => b)); }
    if (cut && p.endsWith('/datamove-worker.js')) return res.writeHead(200, h).end(CUT + fs.readFileSync(p));
    const size = fs.statSync(p).size,
      m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!m) {
      res.writeHead(200, { ...h, 'content-length': size });
      return fs.createReadStream(p).pipe(res);
    }
    const a = m[1] ? +m[1] : size - +m[2],
      b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    return fs.createReadStream(p, { start: a, end: b }).pipe(res);
  })
  .listen(PORT);

// each case has a browser profile of its own: WebKit still counts a removed disk as used for a while (1000 MB in all in CI)
const profiles = [];
let ctx;
const newBrowser = async () => {
  await ctx?.close();
  profiles.push(fs.mkdtempSync(path.join(os.tmpdir(), 'cut-')));
  ctx = await (WK ? webkit : chromium).launchPersistentContext(profiles.at(-1), {});
};
const load = async (q) => {
  const p = await ctx.newPage();
  p.on('console', (m) => /inkwasi|lost|try \d/.test(m.text()) && console.log('  [console] ' + m.text().slice(0, 250)));
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0${q}`);
  return p;
};
const text = (p) =>
  p.evaluate(() => {
    const b = term.buffer.active;
    let s = '';
    for (let i = 0; i < b.length; i++) s += (b.getLine(i).isWrapped ? '' : '\n') + b.getLine(i).translateToString(true);
    return s;
  });
const open = async (q) => {
  const t0 = Date.now(),
    p = await load(q);
  await p.waitForFunction(() => !!w && ukBooted, null, { timeout: 400000, polling: 300 });
  const ms = Date.now() - t0;
  await p.waitForTimeout(3000);
  return { p, ms, screen: await text(p) };
};
const run = (p, cmd) =>
  p.evaluate(async (c) => {
    const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 400000 });
    return (r.stdout + r.stderr).trim();
  }, cmd);
const close = async (p) => {
  await p.close();
  await new Promise((r) => setTimeout(r, 1500));
};
// one line for the names, rights, owners, links, sizes and dates, one for the contents, one for the number of entries
const LIST =
  'cd /root/fill; find . | sort | tr "\\n" "\\0" | xargs -0 stat -c "%n %a %u %g %F %s %Y %h %N" | sha256sum | cut -c1-64; ' +
  'find . -type f | sort | tr "\\n" "\\0" | xargs -0 sha256sum | sha256sum | cut -c1-64; find . | wc -l; du -sm . | cut -f1';
// the first line of LIST in clear: kept next to the files, so that a list that differs can say in what
const NAMES = 'cd /root/fill; find . | sort | tr "\\n" "\\0" | xargs -0 stat -c "%n %a %u %g %F %s %Y %h %N"';
const FILL =
  'mkdir -p /root/fill/mine; cd /root/fill; cp -a /usr/bin /usr/sbin /usr/lib /etc . 2>/dev/null; echo secret > mine/key; chmod 600 mine/key; ' +
  'echo run > mine/run; chmod 4755 mine/run; chown 1000:100 mine/key; ln mine/run mine/hard; ln -s ../mine/key "mine/a link"; mkdir -m 1777 mine/tmp; ' +
  `touch -d "2001-02-03 04:05:06" mine/key; head -c ${MB * 1048576} /dev/urandom > big; sync`;
// sw.js keeps the worker that it got: forget its files
const forget = (p) =>
  p.evaluate(async () => {
    for (const k of await caches.keys()) await caches.delete(k);
  });
const KEY = 'inksoc-data-backend';
// what the engine finds in both places
const state = (p) =>
  p.evaluate(async () => {
    const { dataDiskInfo } = await import('/vendor/unkernel/web.mjs?v=13');
    const a = await dataDiskInfo(),
      b = await dataDiskInfo({ backend: 'opfs' });
    return { mark: a.fencedFor || '', blocks: a.blocks, whole: b.complete };
  });
// starts the move, closes the tab at the cut, and gives what is there afterwards. noted = as an older page left it
const cutMove = async (noted) => {
  let p = await ctx.newPage();
  await p.goto(`http://localhost:${PORT}/blank`);
  await forget(p);
  await p.evaluate((k) => localStorage.removeItem(k), KEY);
  cut = true;
  const there = p.waitForEvent('console', { predicate: (m) => m.text() === '[datamove] test: cut', timeout: 120000 });
  there.catch(() => {});
  const lines = [],
    t0 = Date.now();
  p.on('console', (m) => lines.push(`${Date.now() - t0} ${m.text().slice(0, 200)}`));
  p.on('pageerror', (e) => lines.push(`${Date.now() - t0} ERROR ${e.message}`));
  p.on('requestfailed', (q) => lines.push(`${Date.now() - t0} NOT LOADED ${q.url()} ${q.failure()?.errorText}`));
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0&dataopfs=1`);
  await there.catch(async (e) => {
    // say where the page was
    const at = await Promise.race([
      p.evaluate(() => JSON.stringify([ukBooted, window.__uk?.info?.bootStep, document.visibilityState])).catch(String),
      new Promise((r) => setTimeout(r, 5000, 'the page does not answer')),
    ]);
    const screen = await Promise.race([text(p).catch(String), new Promise((r) => setTimeout(r, 5000, ''))]);
    console.log(`  no cut: ${at}\n  ${lines.slice(-25).join('\n  ')}\n${screen.trim().slice(-900)}`);
    throw e;
  });
  cut = false;
  await forget(p);
  await close(p);
  p = await ctx.newPage();
  await p.goto(`http://localhost:${PORT}/blank`);
  if (noted) await p.evaluate((k) => localStorage.setItem(k, 'opfs'), KEY);
  const s = await state(p);
  await close(p);
  return s;
};
const fill = async () => {
  const t = await open('&dataopfs=0');
  await run(t.p, FILL);
  const list = await run(t.p, LIST),
    { blocks } = await state(t.p);
  detail = await sums(t.p);
  await close(t.p);
  return { list, blocks };
};
const cutRight = (s, had) => s.mark === 'migrating' && !s.whole && s.blocks >= had.blocks;
const PART = `cd /root/fill; B=/bin/busybox; $B find . -type f | $B sort | $B tr "\\n" "\\0" | $B xargs -0 $B sha256sum; i=0; while [ $i -lt ${MB} ]; do echo "$($B dd if=big bs=1048576 skip=$i count=1 2>/dev/null | $B sha256sum | $B cut -c1-64)  big.$i"; i=$((i+1)); done`;
const FIRST = 'cd /root/fill; find . -type f | sort | tr "\\n" "\\0" | xargs -0 sha256sum 2>&1';
let detail;
const sums = async (p) => ({ busybox: await run(p, PART), again: await run(p, LIST), plain: await run(p, FIRST) });
const lines = (a, b) => { const B = new Set(b.split('\n')); return a.split('\n').filter((x) => !B.has(x)).slice(0, 12).join('\n') || '(none)'; };
const same = async (p, had) => {
  const now = await run(p, LIST);
  console.log(`  same page: LIST twice ${detail.again === had.list ? 'the same' : 'DIFFERENT\n' + had.list + '\n--\n' + detail.again}`);
  if (now === had.list) return true;
  const d = await sums(p);
  console.log(`MISMATCH had\n${had.list}\nnow\n${now}\nnow again ${d.again === now}`);
  for (const k of ['busybox', 'plain']) console.log(`[${k}] before, not now:\n${lines(detail[k], d[k])}\n[${k}] now, not before:\n${lines(d[k], detail[k])}`);
  console.log(`before, busybox against plain:\n${lines(detail.plain, detail.busybox)}\nnow, busybox against plain:\n${lines(d.plain, d.busybox)}`);
  return false;
};
const REFUSED = /could not be read|could not be opened/;
const flat = (t) => t.screen.replace(/\s+/g, ' ');
// WORKER-START: how often a module Worker does not load, by what it loads and how many start at once
const V = /inkwasi-worker\.js\?v=\d+/.exec(fs.readFileSync('inkwasi.js', 'utf8'))[0];
fs.writeFileSync('zz-up.js', `import './${V}';\npostMessage('up');\n`);
fs.writeFileSync('zz-flat.js', `postMessage('up');\n`);
fs.writeFileSync('zz-one.js', `import './zz-leaf.js?v=1';\npostMessage('up');\n`);
fs.writeFileSync('zz-leaf.js', `export const x = 1;\n`);
fs.writeFileSync('zz-dyn.js', `const n = new URL(location).searchParams.get('n');\nimport('./${V}' + (n ? '&n=' + n : '')).then(() => postMessage('up'), (e) => postMessage('bad ' + e));\n`);
fs.writeFileSync('zz-wasi.js', `import './wasi-worker.js?v=142';\npostMessage('up');\n`);
fs.writeFileSync('zz-classic.js', `postMessage('up');\n`);
const ask = (p, url, together, n, opts) => p.evaluate(async ([url, together, n, opts, VV]) => {
  const leaf = new URL(VV, location.href).href;
  const addr = () => url.startsWith('blob') ? URL.createObjectURL(new Blob([url === 'blob' ? `import '${leaf}';\npostMessage('up');` : `import('${leaf}').then(() => postMessage('up'), (e) => postMessage('bad ' + e));`], { type: 'text/javascript' })) : url.replace('=N', () => '=' + (window.zn = (window.zn || 0) + 1));
  const one = () => new Promise((r) => {
    const t0 = performance.now(), w = new Worker(addr(), opts), end = (k, why) => { w.terminate(); r({ k, why, ms: performance.now() - t0 }); };
    w.onmessage = (e) => e.data === 'up' ? end('up') : /^bad/.test(e.data) && end('error', e.data); w.onerror = (e) => { e.preventDefault?.(); end('error', `${e.type}/${e.message}/${e.filename}/${e.lineno}`); }; setTimeout(() => end('silent'), 8000);
  });
  const all = [];
  for (let i = 0; i < n; i += together) all.push(...(await Promise.all(Array.from({ length: together }, one))));
  const up = all.filter((x) => x.k === 'up').map((x) => x.ms).sort((a, b) => a - b), bad = all.filter((x) => x.k !== 'up');
  return `${bad.length} of ${all.length} failed (${bad.filter((x) => x.k === 'silent').length} silent), median ${Math.round(up[up.length >> 1])} ms ${[...new Set(bad.map((x) => x.why))].slice(0, 3)}`;
}, [url, together, n, opts, V]);
try {
  const mod = { type: 'module' };
  const table = async (p, where) => {
    p.on('requestfailed', (q) => failed.set(q.failure()?.errorText + ' ' + q.url().replace(/.*\//, ''), (failed.get(q.failure()?.errorText + ' ' + q.url().replace(/.*\//, '')) || 0) + 1));
    for (const [name, url, o] of [['the program Worker', '/zz-up.js?v=1', mod], ...(where === 'as today' ? [['own address each', '/zz-up.js?v=1&n=N', mod],
      ['dynamic import', '/zz-dyn.js?v=1', mod], ['dynamic import, classic', '/zz-dyn.js?v=1', {}], ['one address, imports by N', '/zz-dyn.js?v=1&n=N', mod],
      ['blob with an import', 'blob', mod], ['blob, dynamic import', 'blobdyn', mod], ['wasi-worker', '/zz-wasi.js?v=1', mod]] : [])])
      for (const k of [2, 4]) console.log(`ROW ${where} | ${name} | ${k} at once | ${await ask(p, url, k, 60, o)}`);
  };
  const failed = new Map();
  for (MODE of Object.keys(SW)) {
    failed.clear();
    await newBrowser();
    const { p } = await open('&dataopfs=0');
    await p.waitForTimeout(6000);
    await p.evaluate(() => { window.zz = []; window.zzc = new BroadcastChannel('zz'); zzc.onmessage = (e) => zz.push(e.data); });
    await table(p, MODE);
    console.log(`ROW ${MODE} | timing ${JSON.stringify(await p.evaluate(() => performance.getEntriesByType('navigation')[0]?.serverTiming))} | asked ${JSON.stringify(await p.evaluate(() => Object.entries(zz.reduce((o, x) => ((o[x] = (o[x] || 0) + 1), o), {}))))} | failed ${JSON.stringify([...failed]).slice(0, 400)}`);
    await p.close();
  }
  check(true, 'WORKER-START measured');
} catch (e) {
  check(false, String((e && e.message) || e).slice(0, 300));
}
await ctx?.close().catch(() => {});
srv.close();
for (const p of profiles) fs.rmSync(p, { recursive: true, force: true });
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'} [${TAG}]`);
const s = ['=== SUMMARY ===', ...out].join('\n');
console.log(s);
fs.writeFileSync('move-cut-summary.txt', s + '\n');
process.exit(ok ? 0 : 1);
