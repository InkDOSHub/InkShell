// Item DISK-SAFE: a start never deletes a saved disk it cannot read. Before it, a disk whose header (the file "meta" in OPFS
// kwdisk/kwdata-v1) was damaged was silently made again from the template: every saved file was gone.
//  1. a real first start makes a disk, and a reload finds it again
//  2. header emptied / both header slots damaged / header file missing: the start is refused, the data files stay the same
//     bytes, the terminal says so, no session is saved; with the header put back, the old files are there again
//  3. an unfinished copy from IndexedDB is kept too; a first start that was cut off is made again (it holds nothing)
//  4. the disk's folder cannot be listed, or another page holds the disk: "could not look" is not "empty". Nothing changes,
//     and the disk comes back; held for 10 s only, the start waits for it
//  5. reload and closed page during heavy writes, and a reload just after the start (what an update does): the disk stays
//  6. Erase, with a damaged header too, gives a new disk
// One browser profile kept on disk. Bigger is better: OK count. usage: BROWSER=webkit|chromium node tests/disk-safe.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { webkit, chromium } from 'playwright';

const WK = process.env.BROWSER !== 'chromium';
const TAG = WK ? 'WebKit' : 'Chromium';
const PORT = +(process.env.PORT || 8197);
const ROUNDS = +(process.env.ROUNDS || 3);
const ROOT = process.cwd();
const BASE = `http://localhost:${PORT}/`;
// Chromium runs the kernel in the page, with /data in IndexedDB, unless ?dataopfs=1
const URL0 = `${BASE}index.html?engine=unkernel&net=0${WK ? '' : '&dataopfs=1'}`;
const PROMPT = /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m;
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml',
};

const out = [];
let ok = true;
const check = (good, msg) => {
  if (!good) ok = false;
  out.push(`${good ? 'OK  ' : 'FAIL'} ${msg}`);
  console.log(out.at(-1));
};

let listFails = false; // on: the engine is served with a disk folder that cannot be listed
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(new URL(req.url, BASE).pathname));
  const head = { 'cache-control': 'no-store', 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' };
  if (req.url === '/blank') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>blank</title>');
    return;
  }
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  if (listFails && file.endsWith('vendor/unkernel/web.mjs')) {
    res.writeHead(200, head);
    res.end(fs.readFileSync(file, 'utf8').replace(/async list\(\) ?\{/g, '$&throw Error(4242);'));
    return;
  }
  const size = fs.statSync(file).size;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    const from = +range[1];
    const to = range[2] ? Math.min(+range[2], size - 1) : size - 1;
    res.writeHead(206, { ...head, 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${to}/${size}`, 'content-length': to - from + 1 });
    fs.createReadStream(file, { start: from, end: to }).pipe(res);
    return;
  }
  res.writeHead(200, { ...head, 'accept-ranges': 'bytes', 'content-length': size });
  fs.createReadStream(file).pipe(res);
}).listen(PORT);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-safe-'));
const ctx = await (WK ? webkit : chromium).launchPersistentContext(profile, { viewport: { width: 1200, height: 800 } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the page and its terminal
const logs = new WeakMap();
async function newPage() {
  const page = await ctx.newPage();
  const lines = [];
  logs.set(page, lines);
  page.on('console', (m) => { if (/data disk|kwdisk/.test(m.text())) lines.push(m.text().slice(0, 300)); });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  return page;
}
const text = (page) => page.evaluate(() => {
  const b = term.buffer.active;
  let s = '';
  for (let i = 0; i < b.length; i++) {
    const l = b.getLine(i);
    s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
  }
  return s;
});
async function until(page, re, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const s = await text(page).catch(() => '');
    if (re.test(s)) return s;
  }
  return '';
}
async function boot(page, how) {
  logs.get(page).length = 0;
  if (how === 'reload') await page.reload();
  else await page.goto(URL0);
  await page.evaluate(() => { if (!w) $('start').click(); }).catch(() => {});
  const screen = await until(page, PROMPT, 150000);
  if (screen) await sleep(2500);
  const lost = await page.evaluate(() => (window.__uk && window.__uk.dataNotAttached) || '').catch(() => '?');
  return { up: !!screen, lost, screen, log: logs.get(page).join(' | ') };
}
let count = 0;
async function sh(page, cmd, ms = 90000) {
  const id = 'q' + (++count);
  await page.evaluate(() => term.clear());
  await page.evaluate((t) => send(t), `${cmd}; echo ${id}""-END\r`);
  return until(page, new RegExp(`(?:^|\\n)${id}-END`), ms);
}
const marker = async (page) => (/M=(\S+)/.exec((await sh(page, 'echo "M"=$(cat ~/ds-marker 2>/dev/null || echo none)')).replace(/"M"=/g, '')) || [])[1];
const persistent = (b) => b.up && !b.lost;

// ---- the disk's files, from a page of the same origin with no Linux in it (sync handles exist only in a worker)
const blank = await ctx.newPage();
await blank.goto(BASE + 'blank');
const HEAD = `const top = await navigator.storage.getDirectory();
  const dir = async () => (await top.getDirectoryHandle('kwdisk')).getDirectoryHandle('kwdata-v1');
  const open = async (name) => {
    for (let i = 0; ; i++) {
      try { return await (await (await dir()).getFileHandle(name, { create: true })).createSyncAccessHandle(); } catch (e) {
        if (i > 60) throw e;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  };
  const read = async (name) => { const h = await open(name); const b = new Uint8Array(h.getSize()); h.read(b, { at: 0 }); h.close(); return b; };
  const write = async (name, b) => { const h = await open(name); h.truncate(0); h.write(b, { at: 0 }); h.flush(); h.close(); };`;
async function disk(body, arg, keep) {
  const res = await blank.evaluate(async ([code, a, k]) => {
    const w = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    if (k) window.kept = w;
    const r = await new Promise((done) => { w.onmessage = (e) => done(e.data); w.postMessage(a); });
    if (!k) w.terminate();
    return r;
  }, [`onmessage = async (ev) => { const arg = ev.data; try { ${HEAD}\n${body} } catch (e) { postMessage({ error: String(e) }); } }`, arg, keep]);
  if (res && res.error) throw new Error('disk: ' + res.error);
  return res;
}
// { name: "size sha256" } of every data file ("meta" is the header: opening it when it is missing makes an empty one)
const files = () => disk(`const r = {};
  for await (const [name, f] of (await dir()).entries()) {
    if (name === 'meta') continue;
    const b = await (await f.getFile()).arrayBuffer();
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', b));
    r[name] = b.byteLength + ' ' + Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
  }
  postMessage(r);`);
const same = (a, b) => Object.keys(a).length > 0 && JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const saveHeader = () => disk('postMessage(Array.from(await read("meta")));');
const putHeader = (bytes) => disk('await write("meta", new Uint8Array(arg)); postMessage(1);', bytes);
const hasSession = () => disk('let n = 0; for await (const k of top.keys()) if (/snap/i.test(k)) n++; postMessage(n);');

async function closed(page) {
  await page.close();
  await sleep(1500); // the browser gives the files back a little after the page is gone
}

/* A start on a disk made unreadable by damage(): refused, every data file the same, and all back once the header is. */
async function refused(name, damage) {
  const header = await saveHeader();
  const before = await files();
  await damage(header);
  const page = await newPage();
  const b = await boot(page);
  const said = b.lost || 'NOT refused: ' + b.log.slice(-160);
  check(b.up && /DataDiskFormatError/.test(b.lost), `${name}: Linux starts, the disk is refused (${said})`);
  check(/could not be read\. Nothing was deleted/.test(b.screen), `${name}: the terminal says that nothing was deleted`);
  if (b.up) await sh(page, 'echo x > ~/in-memory; sync');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(2000);
  const kept = await hasSession();
  check(kept === 0, `${name}: no session is saved while /data is in memory (SESSION-OFF: never; ${kept} found)`);
  await closed(page);
  const after = await files();
  const counts = `${Object.keys(before).length} data files before, ${Object.keys(after).length} after`;
  check(same(before, after), `${name}: ${counts}, same bytes: ${same(before, after)}`);
  await putHeader(header);
  await still(`${name}, header put back`);
}

/* The saved disk is in use again, with its old file. */
async function still(name, page) {
  const p = page || await newPage();
  const b = await boot(p, page ? 'reload' : 'goto');
  const m = b.up ? await marker(p) : 'no prompt';
  check(persistent(b) && m === 'm-42', `${name}: persistent ${persistent(b)}, old file ${m}${b.lost ? ' (' + b.lost + ')' : ''}`);
  if (!page) await closed(p);
  return b;
}

async function firstStart() {
  const page = await newPage();
  const b = await boot(page);
  check(persistent(b) && /created from the template/.test(b.log), `first start: a new disk is made (${b.log.slice(0, 120)})`);
  await sh(page, 'echo m-42 > ~/ds-marker; sync');
  await still('reload', page);
  await closed(page);
}

/* Turns the altered engine on or off; the service worker's copy goes too, or the page would run the engine it kept. */
async function setListFails(on) {
  listFails = on;
  await blank.evaluate(async () => {
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    for (const k of await caches.keys()) await caches.delete(k);
  });
}

async function listingFails() {
  const before = await files();
  await setListFails(true);
  const page = await newPage();
  const b = await boot(page);
  const told = /could not be opened yet/.test(b.screen);
  check(b.up && told && /4242/.test(b.lost), `folder cannot be listed: starts in memory and says so (${b.lost.slice(0, 80)})`);
  await closed(page);
  await setListFails(false);
  check(same(before, await files()), 'folder cannot be listed: the data files are the same bytes');
  await still('folder can be listed again');
}

async function heldDisk() {
  const before = await files();
  await disk('self.held = await open("meta"); postMessage(1);', null, true);
  const page = await newPage();
  const b = await boot(page);
  check(b.up && b.lost && /could not be opened yet/.test(b.screen), `held by another page: starts in memory and says so (${b.lost.slice(0, 80)})`);
  await closed(page);
  await blank.evaluate(() => window.kept.terminate());
  await sleep(1500);
  check(same(before, await files()), 'held by another page: the data files are the same bytes');
  await still('held by another page, then let go');
}

/* The case of the owner's iPad: the last page's disk is let go only after a while. 10 s from the moment the engine starts is
   longer than the 5 s it waited in a Worker, and shorter than the 20 s it should wait (DATA_OPEN_WAIT_MS). */
async function heldFor10s() {
  await disk('self.held = await open("meta"); postMessage(1);', null, true);
  const page = await newPage();
  const start = boot(page);
  await page.waitForFunction(() => window.__uk && window.__uk.bootStep === 'createKernel', null, { timeout: 60000, polling: 100 });
  await sleep(10000);
  await blank.evaluate(() => window.kept.terminate());
  const b = await start;
  const m = b.up ? await marker(page) : 'no prompt';
  check(persistent(b) && m === 'm-42', `held for 10 s: the saved disk opens, persistent ${persistent(b)}, old file ${m} ${b.lost.slice(0, 80)}`);
  await closed(page);
}

async function busyWrites() {
  const dd = 'dd if=/dev/urandom of=~/ds-big bs=1M count=300 2>/dev/null &\r';
  let page = await newPage();
  await boot(page);
  for (let i = 1; i <= ROUNDS; i++) {
    await page.evaluate((t) => send(t), dd);
    await sleep(2500);
    await still(`reload ${i} during heavy writes`, page);
    await sh(page, 'rm -f ~/ds-big; sync', 120000);
  }
  for (let i = 1; i <= ROUNDS; i++) {
    await page.evaluate((t) => send(t), dd);
    await sleep(2000);
    await page.close({ runBeforeUnload: false });
    page = await newPage();
    const b = await boot(page);
    const m = b.up ? await marker(page) : 'no prompt';
    check(persistent(b) && m === 'm-42', `page closed ${i} during heavy writes: persistent ${persistent(b)}, old file ${m}`);
    await sh(page, 'rm -f ~/ds-big; sync', 120000);
  }
  // what an update does: the page is loaded again while the disk is being opened and the system set up
  for (const ms of [300, 1500, 4000]) {
    await page.reload();
    await page.evaluate(() => { if (!w) $('start').click(); }).catch(() => {});
    await sleep(ms);
    await still(`reload ${ms} ms after the start`, page);
  }
  await closed(page);
}

async function eraseMakesNew(name, damage) {
  if (damage) await damage();
  const page = await newPage();
  await boot(page);
  await page.evaluate(() => $('erase').click());
  await sleep(6000);
  const b = await boot(page, 'reload');
  const m = b.up ? await marker(page) : 'no prompt';
  check(persistent(b) && m === 'none', `${name}: a new disk is in use (persistent ${persistent(b)}, old file ${m}${b.lost ? ', ' + b.lost : ''})`);
  await closed(page);
}

/* The header as the engine leaves it when the page dies in the middle of making the disk (origin "template") or of the copy
   from IndexedDB ("migrated"): one 4096-byte slot = magic, length, CRC-32, JSON with complete: false. */
async function unfinished(header, origin) {
  const bytes = Buffer.from(header);
  const slot = bytes.subarray(0, 8).some((x) => x) ? bytes.subarray(0, bytes.length / 2) : bytes.subarray(bytes.length / 2);
  const json = JSON.parse(slot.subarray(16, 16 + slot.readUInt32LE(8)).toString());
  const text2 = Buffer.from(JSON.stringify({ ...json, complete: false, origin }));
  const made = Buffer.alloc(bytes.length);
  slot.copy(made, 0, 0, 8);
  made.writeUInt32LE(text2.length, 8);
  made.writeUInt32LE(zlib.crc32(text2), 12);
  text2.copy(made, 16);
  await putHeader([...made]);
}

async function cutOffFirstStart() {
  await unfinished(await saveHeader(), 'template');
  const page = await newPage();
  const b = await boot(page);
  check(persistent(b) && /cut off while it was being made/.test(b.log), `first start cut off: made again, persistent ${persistent(b)} ${b.lost}`);
  await closed(page);
}

const emptied = () => putHeader([]);
const damaged = (header) => putHeader(header.map((x, i) => (i % 97 === 5 ? x ^ 255 : x)));
const missing = () => disk('await (await dir()).removeEntry("meta"); postMessage(1);');

try {
  await firstStart();
  await refused('header emptied', emptied);
  await refused('both header slots damaged', damaged);
  await refused('header file missing', missing);
  await refused('unfinished copy from IndexedDB', (header) => unfinished(header, 'migrated'));
  await listingFails();
  await heldDisk();
  await heldFor10s();
  await busyWrites();
  await eraseMakesNew('Erase');
  await eraseMakesNew('Erase with a damaged header', emptied);
  await cutOffFirstStart();
} catch (e) {
  check(false, 'the test stopped: ' + String((e && e.stack) || e).slice(0, 400));
}
console.log('\n=== SUMMARY ===');
console.log(`DISK-SAFE [${TAG}]: ${out.filter((l) => l.startsWith('OK')).length} of ${out.length} checks OK (more is better)`);
for (const l of out) console.log(l);
console.log(ok ? 'RESULT OK' : 'RESULT FAIL');
await Promise.race([ctx.close().catch(() => {}), sleep(10000)]);
server.close();
fs.rmSync(profile, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
