// Item DISK-CHROME: two tabs of the same browser. The first owns the saved disk; the second gets a copy of its files in memory.
// 1. a second tab reads the first one's files (sha256 of 16 MB) and may change them without touching the saved ones;
// 2. it does not say that the browser closed the tab, and its closing leaves the first tab's mark alone; 3. a tab that really
// went away is still reported; 4. more than 256 MB of files: a line says that they were not copied; 5. copies made while the
// first tab writes are whole: e2fsck finds no fault after the journal, a file from before has its sha256 (and copies made without
// the second look show whether this test can see a torn one;
// 5b does it with a small writer made for that); 6. the copy's script does not load: the tab starts all the same;
// 7. no network: the second tab has the files. BROWSER=chromium|webkit
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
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
  TAG = (process.env.CI ? 'CI' : 'local') + (WK ? '-WebKit' : '-Chromium');
const root = process.cwd(),
  PORT = 8183,
  ALIVE = 'inkshell-alive',
  SAYS_CLOSED = /The browser closed this tab last time/;
const out = [];
let ok = true,
  noScript = false,
  noNetwork = false;
const images = [];
const check = (c, m) => {
  out.push(`${c ? 'OK  ' : 'FAIL'} ${m}`);
  console.log(out.at(-1));
  if (!c) ok = false;
};
// 5b. a disk of four pieces whose writer puts 1, 2, 3... into the pieces in turn, and rests 0.3 s after every 200 rounds
const WRITER = `(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await (await root.getDirectoryHandle('kwdisk', { create: true })).getDirectoryHandle('kwdata-v1', { create: true });
  const file = async (name) => (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
  const json = new TextEncoder().encode(JSON.stringify({ seq: 1, complete: true, extent: 4194304, size: 16777216 }));
  const head = new Uint8Array(8192);
  head.set(new TextEncoder().encode('KWOPFSH1'));
  new DataView(head.buffer).setUint32(8, json.length, true);
  head.set(json, 16);
  const meta = await file('meta');
  meta.write(head, { at: 0 });
  const pieces = [];
  for (let i = 0; i < 4; i++) pieces.push(await file('e' + i));
  for (const h of pieces) h.write(new Uint8Array(4194304).fill(7), { at: 0 });
  for (let n = 1; ; n++) {
    for (const h of pieces) h.write(new Uint32Array(1024).fill(n), { at: 0 });
    if (n === 1) postMessage('ready');
    if (n % 200 === 0) await new Promise((r) => setTimeout(r, 300));
  }
})().catch((e) => postMessage(String(e)));`;
const srv = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (req.method === 'POST' && p.endsWith('/test-image')) {
      const parts = [];
      req.on('data', (d) => parts.push(d)).on('end', () => res.end(String(images.push(Buffer.concat(parts)))));
      return;
    }
    if (p.endsWith('/writer.js')) {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(WRITER);
      return;
    }
    if (p.endsWith('/one-look.js')) {
      const own = fs.readFileSync(path.join(root, 'uk-disk-copy.js'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(own.replace('if (!changed) return', 'if (known.size) return'));
      return;
    }
    if (noScript && p.endsWith('/uk-disk-copy.js')) {
      res.writeHead(503).end();
      return;
    }
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    const h = {
      'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'accept-ranges': 'bytes',
    };
    const size = fs.statSync(p).size,
      m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const a = m[1] ? +m[1] : size - +m[2],
        b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
      fs.createReadStream(p, { start: a, end: b }).pipe(res);
    } else {
      res.writeHead(200, { ...h, 'content-length': size });
      fs.createReadStream(p).pipe(res);
    }
  })
  .listen(PORT);

const socks = new Set();
srv.on('connection', (c) => socks.add(c) && c.on('close', () => socks.delete(c)));

/** The engine's sparse image as a disk file; what e2fsck says after the journal, and the sha256 of a file on it. */
function lookAt(image, file) {
  const disk = path.join(profile, 'copy.img'),
    fd = fs.openSync(disk, 'w'),
    count = image.readUInt32LE(20);
  fs.ftruncateSync(fd, Number(image.readBigUInt64LE(8)));
  for (let i = 0; i < count; i++) {
    const from = 24 + 8 * count + 4096 * i;
    fs.writeSync(fd, image, from, 4096, Number(image.readBigUInt64LE(24 + 8 * i)) * 4096);
  }
  fs.closeSync(fd);
  const sh = (c) =>
    spawnSync('sh', ['-c', c], {
      env: { ...process.env, D: disk, F: file, PATH: process.env.PATH + ':/sbin:/usr/sbin' },
    });
  sh('e2fsck -y -E journal_only "$D"');
  // -p corrects what is normal after a power cut (the counts of free blocks) and refuses a real fault
  const fsck = sh('e2fsck -fp "$D" 2>&1'),
    sum = sh('debugfs -R "cat $F" "$D" 2>/dev/null | sha256sum | cut -c1-64');
  fs.rmSync(disk);
  return { clean: fsck.status < 2, sum: String(sum.stdout).trim(), says: String(fsck.stdout).trim().slice(0, 300) };
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-'));
const ctx = await (WK ? webkit : chromium).launchPersistentContext(profile, {});
const open = async () => {
  const p = await ctx.newPage(),
    t0 = Date.now();
  p.on('pageerror', (e) => {
    // with the server stopped (case 7) WebKit names here every file that the browser did not keep
    if (noNetwork && /Load failed|^\/localhost:\d+\/assets\//.test(e.message)) return;
    if (!/Importing a module script failed/.test(e.message))
      check(false, 'page error: ' + String(e.message).slice(0, 150)); // WebKit, on main too
  });
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0&mem=512`);
  await p.waitForFunction(() => !!w && bootTail === null && ukBooted, null, { timeout: 240000, polling: 300 });
  const ms = Date.now() - t0;
  await p.waitForTimeout(3000);
  return { p, ms };
};
const run = (p, cmd) =>
  p.evaluate(async (c) => {
    const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 240000 });
    return (r.stdout + r.stderr).trim();
  }, cmd);
const text = (p) =>
  p.evaluate(() => {
    const b = term.buffer.active;
    let s = '';
    for (let i = 0; i < b.length; i++) {
      const l = b.getLine(i);
      s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
    }
    return s;
  });
const mark = (p) => p.evaluate((k) => localStorage.getItem(k), ALIVE);
const copyInfo = (p) => p.evaluate(() => JSON.stringify(window.__uk.diskCopy || null));
try {
  const a = await open();
  const sha = await run(
    a.p,
    'cd /root; head -c 16777216 /dev/urandom > big; echo first > f; ln -s f link; sync; sha256sum big | cut -c1-64',
  );
  const markA = await mark(a.p);
  const b = await open(),
    screen = await text(b.p);
  const shaB = await run(b.p, 'sha256sum /root/big | cut -c1-64');
  const times = `first start ${a.ms} ms, second ${b.ms} ms, copy ${await copyInfo(b.p)}`;
  check(shaB === sha && sha.length === 64, `1. the second tab has the first one's 16 MB file, same sha256 (${times})`);
  check(
    (await run(b.p, 'cat /root/link; echo second > /root/f; sync; cat /root/f')) === 'first\nsecond',
    '1. it can change its copy',
  );
  const own = await run(a.p, 'cat /root/f; echo more >> /root/f; sync; cat /root/f');
  check(own === 'first\nfirst\nmore', "1. the first tab's file is as it was, and the first tab still writes");
  check(/already open in another tab/.test(screen), '1. the terminal says that the other tab keeps the saved disk');
  check(!SAYS_CLOSED.test(screen), '2. it does not say that the browser closed the tab');
  await b.p.close({ runBeforeUnload: false });
  check(
    !!markA && (await mark(a.p)) === markA,
    `2. the first tab's mark is still there after the second one closed (${markA})`,
  );
  await a.p.close();
  const c = await open();
  check(
    (await run(c.p, 'cat /root/f; sha256sum /root/big | cut -c1-64')) === `first\nmore\n${sha}`,
    "3. opened again: the saved files are the first tab's",
  );
  await c.p.goto('about:blank');
  await c.p.goto(`http://localhost:${PORT}/VERSION-none`).catch(() => {});
  await c.p.evaluate((k) => localStorage.setItem(k, '512'), ALIVE); // as a tab leaves it that died without pagehide
  await c.p.close();
  await new Promise((r) => setTimeout(r, 2000));
  const d = await open();
  check(SAYS_CLOSED.test(await text(d.p)), '3. a tab that really went away is still reported');
  // 5. the first tab copies a folder and syncs, again and again: with a rest of 1 s, and without
  const idle = await ctx.newPage();
  await idle.goto(`http://localhost:${PORT}/none`);
  for (const [rest, script, tries] of [
    [1, 'uk-disk-copy.js', 12],
    [0, 'uk-disk-copy.js', 5],
    [0, 'one-look.js', 25],
  ]) {
    await run(
      d.p,
      'touch /root/go; (i=0; while [ -e /root/go ]; do i=$((i+1)); rm -rf /root/w$((i%3)); cp -r /etc /root/w$((i%3)); ' +
        `sync; sleep ${rest}; done; touch /root/end) >/dev/null 2>&1 &`,
    );
    images.length = 0;
    const why = await idle.evaluate(
      async ([f, n]) => {
        const { copySavedDisk } = await import('/' + f),
          all = [];
        for (let i = 0; i < n; i++) {
          const r = await copySavedDisk(268435456);
          if (r.image) await fetch('/test-image', { method: 'POST', body: r.image });
          all.push(r.why || 'copied');
          await new Promise((x) => setTimeout(x, 137));
        }
        return all;
      },
      [script, tries],
    );
    await run(d.p, 'rm -f /root/go; while [ ! -e /root/end ]; do sleep 1; done; rm -rf /root/w? /root/end; sync');
    const bad = images.map((x) => lookAt(x, '/distros/alpine/upper/root/big')).filter((x) => !x.clean || x.sum !== sha),
      busy = why.filter((x) => x === 'busy').length,
      info = `first tab writes, rest ${rest} s: ${images.length} copies, ${busy} given up as busy, ${bad.length} not whole`;
    if (script === 'one-look.js')
      console.log(out[out.push(`INFO 5. without the second look, ${info}`) - 1], bad[0] || '');
    else check(!bad.length && images.length + busy === tries && (images.length || !rest), `5. ${info}`);
    if (bad[0]) console.log(bad[0]);
  }
  await idle.goto(`http://127.0.0.1:${PORT}/none`); // another site for the browser: it has its own private files
  const torn = await idle.evaluate(async () => {
    const said = await new Promise((r) => (new Worker('/writer.js').onmessage = (e) => r(e.data)));
    if (said !== 'ready') return { error: said };
    const all = {};
    for (const f of ['uk-disk-copy.js', 'one-look.js']) {
      const { copySavedDisk } = await import('/' + f);
      all[f] = { copies: 0, torn: 0 };
      // without the second look: until one torn copy was seen
      for (let i = 0; f === 'one-look.js' ? i < 400 && !all[f].torn : i < 30; i++) {
        const r = await copySavedDisk(268435456);
        if (!r.image) continue;
        const v = new DataView(r.image.buffer),
          n = [0, 1, 2, 3].map((k) => v.getUint32(24 + 8 * 4096 + k * 4194304, true));
        all[f].copies++;
        // at any one moment a piece has what the first one has, or one less, and never more than the piece before it
        if (n.some((x, k) => x < n[0] - 1 || (k && x > n[k - 1]))) all[f].torn++;
      }
    }
    return all;
  });
  const [two, one] = [torn['uk-disk-copy.js'] || {}, torn['one-look.js'] || {}];
  check(
    two.copies > 0 && two.torn === 0 && one.torn > 0,
    `5b. four pieces written in turn: ${two.torn} of ${two.copies} copies torn, without the second look ${one.torn} of ${one.copies} ${torn.error || ''}`,
  );
  await idle.close();

  // 6. and 7.
  const forget = () =>
    d.p.evaluate(async () => {
      const c = await caches.open('inkshell-files-1');
      let n = 0;
      for (const k of await c.keys()) if (/uk-disk-copy\.js\?v=/.test(k.url)) n += await c.delete(k);
      return n;
    });
  const kept = await forget();
  noScript = true;
  const f = await open();
  check(
    /could not be copied to this tab/.test(await text(f.p)) &&
      (await run(f.p, 'ls /root/big 2>&1')).includes('No such'),
    `6. the copy's script does not load: the tab starts without the files and says so (${await copyInfo(f.p)})`,
  );
  await f.p.close();
  noScript = false;
  const g = await open(); // brings the script back
  await g.p.close();
  await new Promise((r) => {
    srv.close(r);
    for (const c of socks) c.destroy();
  });
  noNetwork = true;
  const h = await open(),
    shaH = await run(h.p, '/bin/busybox sha256sum /root/big | cut -c1-64');
  check(
    kept === 1 && shaH === sha,
    `7. no network: the second tab has the files (script kept by the first start: ${kept}; ${shaH}; ${await copyInfo(h.p)})`,
  );
  await h.p.close();
  noNetwork = false;
  srv.listen(PORT);

  // 4.
  const wrote = await run(d.p, 'head -c 283115520 /dev/urandom > /root/huge && sync && wc -c < /root/huge');
  const e = await open(),
    late = await text(e.p);
  const says = /more than \d+ MB: not copied to this tab/.test(late),
    absent = (await run(e.p, 'ls /root/huge 2>&1')).includes('No such');
  check(
    wrote === '283115520' && says && absent,
    `4. 270 MB of files (${wrote}): starts without them and says so (${await copyInfo(e.p)})`,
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
fs.writeFileSync('second-tab-summary.txt', s + '\n');
process.exit(ok ? 0 : 1);
