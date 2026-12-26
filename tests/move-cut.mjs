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
import { createHash } from 'node:crypto';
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
const srv = http
  .createServer((req, res) => {
    if (req.url === '/blank') return res.writeHead(200, { 'content-type': 'text/html' }).end('');
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.writeHead(404).end();
    const h = {
      'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'accept-ranges': 'bytes',
    };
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
// The disk: names, rights, owners, links, sizes and dates, then the sum of every file and of every MB of the big one. Only BusyBox, so that
// a list that differs is the disk's fault and not a program's. Kept here, not on the disk that is tested.
const LIST =
  'cd /root/fill; B=/bin/busybox; $B find . | $B sort | $B tr "\\n" "\\0" | $B xargs -0 $B stat -c "%n %a %u %g %F %s %Y %h %N"; ' +
  'echo; $B find . -type f | $B sort | $B tr "\\n" "\\0" | $B xargs -0 $B sha256sum; echo; ' +
  `i=0; while [ $i -lt ${MB} ]; do ` +
  'echo "$($B dd if=big bs=1048576 skip=$i count=1 2>/dev/null | $B sha256sum | $B cut -c1-64)  big, MB $i"; i=$((i + 1)); done';
// PIPE-EMPTY: the same sums through the programs a user gets. Before app 534 a pipeline gave nothing in 3 of about 100 new browsers (WebKit, CI):
// its Workers did not start (tests/worker-start.mjs) and no stage said a word. So each one leaves its exit code and its errors.
const stage = (c, n) => `{ ${c} 2>/tmp/e${n}; echo $? >/tmp/r${n}; }`;
const PIPE =
  'cd /root/fill; ' +
  ['find . -type f', 'sort', 'tr "\\n" "\\0"', 'xargs -0 sha256sum'].map(stage).join(' | ') +
  ' | sha256sum | cut -c1-64; for i in 0 1 2 3; do echo "  stage $i: exit $(cat /tmp/r$i), $(head -c 200 /tmp/e$i)"; done';
const pipe = async (p, list, name) => {
  const want = createHash('sha256')
      .update(list.split('\n\n')[1] + '\n')
      .digest('hex'),
    got = await run(p, PIPE),
    right = got.startsWith(want);
  check(right, `${name}: find | sort | tr | xargs sha256sum gives the sums of the files that are there`);
  if (!right) console.log(`  should be ${want}, is ${got}\n  asked again: ${await run(p, PIPE)}`);
};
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
    const { dataDiskInfo } = await import('/vendor/unkernel/web.mjs?v=14');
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
  const list = await run(t.p, LIST);
  await pipe(t.p, list, 'a new browser');
  const { blocks } = await state(t.p);
  await close(t.p);
  return { list, blocks };
};
const cutRight = (s, had) => s.mark === 'migrating' && !s.whole && s.blocks >= had.blocks;
// every file as before? If not, say what differs, and whether a second look says the same
const same = async (p, had) => {
  const now = await run(p, LIST);
  if (now === had.list) return true;
  const only = (a, b) => {
    const there = new Set(b.split('\n'));
    const l = a.split('\n').filter((x) => !there.has(x));
    return `${l.length} lines\n${l.slice(0, 12).join('\n')}`;
  };
  console.log(`  only before: ${only(had.list, now)}\n  only now: ${only(now, had.list)}`);
  return false;
};
const REFUSED = /could not be read|could not be opened/;
const flat = (t) => t.screen.replace(/\s+/g, ' ');
try {
  await newBrowser();
  let had = await fill(),
    s = await cutMove(false);
  check(cutRight(s, had), `1. cut at the right place: ${JSON.stringify(s)}, blocks before ${had.blocks}`);
  let t = await open('&dataopfs=1');
  check(
    (await same(t.p, had)) && !REFUSED.test(flat(t)),
    `1. the next start has every file, right, owner, link and date (start ${t.ms} ms)`,
  );
  await pipe(t.p, had.list, '1. after the move');
  await run(t.p, 'echo after > /root/after; sync');
  await close(t.p);

  // 3 comes here: the disk of 1 is moved now
  let p = await ctx.newPage();
  await p.goto(`http://localhost:${PORT}/blank`);
  await p.evaluate(async (k) => {
    localStorage.removeItem(k);
    const { dataDiskStore } = await import('/vendor/unkernel/web.mjs?v=14');
    const { store } = dataDiskStore(0);
    await store.putMeta({ fenced: 'migrating' });
    await store.close();
  }, KEY);
  await close(p);
  t = await open('&dataopfs=1');
  check(
    (await run(t.p, 'cat /root/after')) === 'after' && (await same(t.p, had)) && !REFUSED.test(flat(t)),
    '3. the new disk is whole, only the last note was missing: it stays in use, with what was written after the move',
  );
  await close(t.p);

  await newBrowser();
  had = await fill();
  s = await cutMove(true);
  check(cutRight(s, had), `2. a disk stuck by an older page: ${JSON.stringify(s)}, blocks before ${had.blocks}`);
  t = await open('&dataopfs=1');
  const said = /Nothing was deleted.*was cut off.*reload this page once/.test(flat(t));
  s = await state(t.p);
  check(
    said && s.blocks >= had.blocks,
    `2. the first start says to reload (${said}) and removes nothing (${s.blocks} blocks)`,
  );
  await close(t.p);
  t = await open('&dataopfs=1');
  check((await same(t.p, had)) && !REFUSED.test(flat(t)), `2. the second start has every file (start ${t.ms} ms)`);
  await close(t.p);

  // the same unfinished copy, but the old disk is gone: nothing to finish it from, so no promise
  await newBrowser();
  await fill();
  await cutMove(true);
  p = await ctx.newPage();
  await p.goto(`http://localhost:${PORT}/blank`);
  await p.evaluate(
    () =>
      new Promise((res, rej) => {
        const r = indexedDB.deleteDatabase('kwdisk:kwdata-v1');
        r.onsuccess = res;
        r.onerror = r.onblocked = () => rej(new Error('the test cannot remove its own disk'));
      }),
  );
  await close(p);
  t = await open('&dataopfs=1');
  check(
    /could not be read\. Nothing was deleted/.test(flat(t)) && !/reload this page once/.test(flat(t)),
    '4. an unfinished copy without the old disk: refused with the old words, no word about a reload',
  );
  await close(t.p);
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
