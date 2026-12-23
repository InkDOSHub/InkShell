// Item DISK-CHROME: the move of a saved IndexedDB /data to OPFS keeps every file, whatever happens on the way. A filled disk (a copy
// of /usr with its rights, owners, links and dates, and MB megabytes of random data) is listed and summed before and after:
// 1. too little room for both copies: the old disk opens, with a line; 2. the tab is closed in the middle of the move, and just after
// the engine marked the old disk as moved, before the new one is whole: the old disk
// opens (?dataidb=1); 3. the move, whole; 4. the old copy stays through the start that moved it and any start whose check fails, and goes in the next good one;
// 5. ?dataidb=1 after it: the same files. BROWSER=chromium|webkit MB=400 (250 in WebKit: CI lets the site keep about 800 MB)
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
  MB = +(process.env.MB || (WK ? 250 : 400));
const root = process.cwd(),
  PORT = 8184;
const out = [];
let ok = true,
  change = '';
const check = (c, m) => {
  out.push(`${c ? 'OK  ' : 'FAIL'} ${m}`);
  console.log(out.at(-1));
  if (!c) ok = false;
};
// what is put before the worker that moves the disk. A worker that hangs says so first; then the test closes the tab
const HANG = (m) => `{ console.log('[datamove] test: ${m}'); for (;;); }`;
const WRITES = 'const H = FileSystemSyncAccessHandle.prototype, { write, flush } = H;\n';
const CHANGES = {
  noRoom: // only 1 MB is left. On the prototype: WebKit may make a new navigator.storage object, without what was set on the old one
    'StorageManager.prototype.estimate = async () => ({ quota: 1048576, usage: 0 }); console.log("[datamove] test: no room");\n',
  middle: `${WRITES} let bytes = 0; H.write = function (b, o) { if ((bytes += b.byteLength) > 5e7) ${HANG('middle')} return write.call(this, b, o); };\n`,
  // the old disk is marked, and the new one gets nothing more
  end:
    `${WRITES} let marked = false; const { put } = IDBObjectStore.prototype;\n` +
    "IDBObjectStore.prototype.put = function (v, k) { if (k === 'fenced' && v === 'migrating') marked = true; return put.call(this, v, k); };\n" +
    `H.write = function (b, o) { if (marked) ${HANG('end')} return write.call(this, b, o); };\n` +
    `H.flush = function () { if (marked) ${HANG('end')} return flush.call(this); };\n`,
};
const srv = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.writeHead(404).end();
    const h = {
      'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'accept-ranges': 'bytes',
    };
    if (change && p.endsWith('/datamove-worker.js'))
      return res.writeHead(200, h).end(CHANGES[change] + fs.readFileSync(p));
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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'move-'));
const ctx = await (WK ? webkit : chromium).launchPersistentContext(profile, {});
const load = async (q) => {
  const p = await ctx.newPage();
  p.on('console', (m) => /datamove|data disk/.test(m.text()) && console.log('  [console] ' + m.text().slice(0, 250)));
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
const FILL =
  'mkdir -p /root/fill/mine; cd /root/fill; cp -a /usr/bin /usr/sbin /usr/lib /etc . 2>/dev/null; echo secret > mine/key; chmod 600 mine/key; ' +
  'echo run > mine/run; chmod 4755 mine/run; chown 1000:100 mine/key; ln mine/run mine/hard; ln -s ../mine/key "mine/a link"; mkdir -m 1777 mine/tmp; ' +
  `touch -d "2001-02-03 04:05:06" mine/key; head -c ${MB * 1048576} /dev/urandom > big; sync`;
// sw.js keeps the changed worker: forget its files
const forget = async (p) => {
  change = '';
  await p.evaluate(async () => {
    for (const k of await caches.keys()) await caches.delete(k);
  });
};
const cutAt = async (where, noted) => {
  change = where;
  const p = await ctx.newPage(),
    there = p.waitForEvent('console', { predicate: (m) => m.text() === '[datamove] test: ' + where, timeout: 120000 });
  there.catch(() => {});
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0`);
  await there;
  await forget(p);
  if (noted) await p.evaluate(() => localStorage.setItem('inksoc-data-backend', 'opfs'));
  await close(p);
};
const marked = (p) =>
  p.evaluate(async () => (await (await import('/vendor/unkernel/web.mjs?v=13')).dataDiskInfo()).fenced);
// the blocks that the old IndexedDB disk still has
const oldBlocks = (p) =>
  p.evaluate(async () => {
    const { dataDiskInfo } = await import('/vendor/unkernel/web.mjs?v=13');
    return (await dataDiskInfo({ backend: 'idb' })).blocks;
  });
const settle = (p) => p.waitForTimeout(12000); // the page checks the disk after a good start, and removes the old copy when it may
try {
  let t = await open('&dataidb=1');
  await run(t.p, FILL);
  const before = await run(t.p, LIST),
    [, , entries, size] = before.split('\n'),
    same = async (p) => (await run(p, LIST)) === before;
  check(entries > 300 && size > MB, `0. IndexedDB disk filled: ${entries} entries, ${size} MB`);
  await close(t.p);

  change = 'noRoom';
  t = await open('');
  const line = /\/data stays in IndexedDB this time: not enough browser storage/.test(t.screen);
  check(
    line && (await same(t.p)),
    `1. too little room for both copies: says so (${line}), the old disk has every file`,
  );
  await run(t.p, 'sync');
  await forget(t.p);
  await close(t.p);

  await cutAt('middle');
  t = await open('&dataidb=1');
  check(await same(t.p), '2. tab closed in the middle of the move: the old disk has every file');
  await close(t.p);
  await cutAt('end');
  t = await open('&dataidb=1');
  check(
    (await same(t.p)) && !(await marked(t.p)),
    '2. tab closed after the old disk was marked as moved: it is in use again, with every file',
  );
  await forget(t.p);
  await close(t.p);
  // the same, and an older page noted the move as done: one start says so, the next one moves the disk
  await cutAt('end', true);
  t = await open('');
  check(
    /was cut off\. Nothing was deleted/.test(t.screen.replace(/\s+/g, ' ')),
    '2. the same after an older page: says to reload',
  );
  await close(t.p);

  t = await open('');
  const moved = /\/data moved to faster storage[^\]]*/.exec(t.screen);
  check(
    moved && (await same(t.p)),
    `3. ${moved ? moved[0] : 'NOT moved: ' + /\/data stays[^\]]*|$/.exec(t.screen)[0]}; every file, right, owner, link and date is the same (start ${t.ms} ms)`,
  );
  await run(t.p, 'echo after > /root/after; sync');
  await settle(t.p);
  const kept = await oldBlocks(t.p);
  // a start whose check fails: the page's own function, with a Linux that says no
  const module = await t.p.evaluate(
    () => performance.getEntriesByType('resource').find((x) => /\/uk-disk\.js/.test(x.name)).name,
  );
  await t.p.evaluate(async (m) => {
    await (await import(m)).clearMovedIdb({ vm: { exec: async () => ({ exitCode: 1 }) } });
  }, module);
  const bad = await oldBlocks(t.p);
  await close(t.p);
  t = await open('');
  let left = kept;
  for (const end = Date.now() + 90000; left && Date.now() < end; left = await oldBlocks(t.p))
    await t.p.waitForTimeout(2000);
  check(
    kept > 0 && bad === kept && left === 0 && (await same(t.p)),
    `4. blocks of the old copy: ${kept} after the start that moved it, ${bad} after a failed check, ${left} after the next start; the files are the same`,
  );
  await close(t.p);
  t = await open('&dataidb=1');
  check(
    (await run(t.p, 'cat /root/after')) === 'after' && (await same(t.p)),
    '5. ?dataidb=1 after the move: the same files, not an old or empty disk',
  );
} catch (e) {
  check(false, String((e && e.message) || e).slice(0, 300));
}
await ctx.close().catch(() => {});
srv.close();
fs.rmSync(profile, { recursive: true, force: true });
out.push(`RESULT ${ok ? 'PASS' : 'FAIL'} [${TAG}]`);
const s = ['=== SUMMARY ===', ...out].join('\n');
console.log(s);
fs.writeFileSync('data-move-summary.txt', s + '\n');
process.exit(ok ? 0 : 1);
