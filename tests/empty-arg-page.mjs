// Item EMPTY-ARG on the real page: empty arguments reach the WebAssembly programs, with memory shared between the page and its Workers
// (inkwasi-worker.js) and without (wasi-worker.js, through the service worker). tests/empty-arg.mjs has every way to start a program.
// BROWSER=webkit|chromium node tests/empty-arg-page.mjs   (needs playwright; ROOT=dir serves another copy of the page)
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { REAL_HEADERS } from './real-headers.mjs';

const E = process.env,
  root = path.resolve(E.ROOT || '.'),
  WK = E.BROWSER === 'webkit',
  TAG = `${E.CI ? 'CI' : 'local'}-${WK ? 'WebKit' : 'Chromium'}`,
  PORT = 8194;
const TYPES = {
  html: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  wasm: 'application/wasm',
};
let headers = {};
const server = http
  .createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    const size = fs.statSync(file).size,
      type = TYPES[path.extname(file).slice(1)] || 'application/octet-stream',
      head = { ...headers, 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes' },
      m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''),
      start = m ? (m[1] ? +m[1] : size - +m[2]) : 0,
      end = m && m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (m) head['content-range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(m ? 206 : 200, { ...head, 'content-length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  })
  .listen(PORT);

const lines = [];
let bad = 0;
const check = (ok, msg) => {
  lines.push(`${ok ? 'OK  ' : 'FAIL'} ${msg}`);
  console.log(lines.at(-1));
  if (!ok) bad++;
};
const CASES = [
  ["grep -c '' f", '3', 0],
  ["grep a '' f 2>/dev/null", 'f:a 2', 2],
  ["busybox cat f | grep -n -e '' -e 'x  y'", '1:b 1\n2:a 2\n3:', 0],
  ["sort -k '' f 2>&1 | busybox wc -l", '1', 0],
];

async function visit(shared) {
  headers = shared ? REAL_HEADERS : {};
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-arg-')),
    ctx = await (WK ? webkit : chromium).launchPersistentContext(profile, { viewport: { width: 1200, height: 900 } }),
    page = ctx.pages()[0] || (await ctx.newPage()),
    how = shared ? 'shared memory' : 'service worker';
  page.on('dialog', (d) => d.accept().catch(() => {}));
  const screen = () =>
    page.evaluate(() => {
      const b = term.buffer.active;
      let s = '';
      for (let i = 0; i < b.length; i++) {
        const l = b.getLine(i);
        s += (l.isWrapped || !i ? '' : '\n') + l.translateToString(true);
      }
      return s;
    });
  let n = 0;
  const run = async (cmd, limit = 40000) => {
    const end = new RegExp(`E${++n}-(\\d+)-END`);
    await page.evaluate((t) => send(t), `clear; { ${cmd}; } 2>&1 </dev/null; echo "E"${n}-$?-END\r`);
    for (const t0 = Date.now(); Date.now() - t0 < limit; await page.waitForTimeout(50)) {
      const s = await screen(),
        m = end.exec(s);
      if (m) return { out: s.slice(0, m.index).trim(), rc: +m[1] };
    }
    return { out: 'no end: ' + (await screen()).trim().slice(-200), rc: -1 };
  };
  try {
    await page.goto(`http://localhost:${PORT}/index.html?engine=unkernel`);
    await page.evaluate(() => w || $('start').click());
    await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 180000, polling: 200 });
    for (let i = 0; i < 240 && !/type help/.test(await screen()); i++) await page.waitForTimeout(250);
    const isolated = await page.evaluate(() => crossOriginIsolated);
    check(isolated === shared, `${how}: crossOriginIsolated is ${isolated}`);
    const ready = await run(
      "cd /tmp; printf 'b 1\\na 2\\n\\n' > f; until [ -x /usr/local/sbin/grep ]; do busybox sleep 0.1; done; " +
        'until grep -V | busybox grep -q GNU && sort --version | busybox grep -q GNU; do busybox sleep 1; done',
      120000,
    );
    check(ready.rc === 0, `${how}: grep and sort are the GNU ones of the catalog${ready.rc ? ': ' + ready.out : ''}`);
    for (const [cmd, out, rc] of CASES) {
      const got = await run(cmd),
        ok = got.out === out && got.rc === rc;
      check(ok, `${how}: ${cmd}${ok ? '' : ` -> ${JSON.stringify(got.out.slice(0, 200))} rc ${got.rc}`}`);
    }
  } catch (e) {
    check(false, `${how}: ${e.message.slice(0, 300)}`);
  }
  await ctx.close();
}
await visit(true);
await visit(false);
server.close();
console.log('=== SUMMARY ===');
console.log(`EMPTY-ARG page [${TAG}]: ${bad ? bad + ' FAIL' : 'OK'}, ${lines.length} checks`);
for (const l of lines) console.log(l);
process.exit(bad ? 1 : 0);
