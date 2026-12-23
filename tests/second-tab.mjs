// Item DISK-CHROME: two tabs of the same browser. The first owns the saved disk; the second gets a copy of its files in memory.
// 1. a second tab reads the first one's files (sha256 of 16 MB) and may change them without touching the saved ones;
// 2. it does not say that the browser closed the tab, and its closing leaves the first tab's mark alone; 3. a tab that really
// went away is still reported; 4. more than 256 MB of files: a line says that they were not copied. BROWSER=chromium|webkit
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
  TAG = (process.env.CI ? 'CI' : 'local') + (WK ? '-WebKit' : '-Chromium');
const root = process.cwd(),
  PORT = 8183,
  ALIVE = 'inkshell-alive',
  SAYS_CLOSED = /The browser closed this tab last time/;
const out = [];
let ok = true;
const check = (c, m) => {
  out.push(`${c ? 'OK  ' : 'FAIL'} ${m}`);
  console.log(out.at(-1));
  if (!c) ok = false;
};
const srv = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-'));
const ctx = await (WK ? webkit : chromium).launchPersistentContext(profile, {});
const open = async () => {
  const p = await ctx.newPage(),
    t0 = Date.now();
  p.on('pageerror', (e) => {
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
