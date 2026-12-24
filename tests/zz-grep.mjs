// WORKER-START: the Workers of the WebAssembly programs start in every browser, from a site that sends the isolation headers itself (the
// Hub) and from one that does not (GitHub Pages: sw.js adds them). There WebKit blocks all but one of the module Workers that load together
// (30 of 60 when 2 start together, 45 of 60 when 4 do); a program that was never started ended without a word, so a pipeline gave nothing.
// Each round runs sort | sha256sum | sort | sha256sum with the catalog's programs; BusyBox says what is right.
// Smaller is better: wrong answers and Workers lost. BROWSER=chromium|webkit ROUNDS=60 TREE=another tree, to see it fail
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REAL_HEADERS } from './real-headers.mjs';

const pw = await import(process.env.PW || 'playwright');
const NAME = process.env.BROWSER === 'webkit' ? 'webkit' : 'chromium',
  ROUNDS = +(process.env.ROUNDS || 60),
  root = path.resolve(process.env.TREE || '.');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
let headers = {};
const srv = http
  .createServer((q, r) => {
    const f = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!f.startsWith(root) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return r.writeHead(404, headers).end();
    const size = fs.statSync(f).size,
      m = /^bytes=(\d*)-(\d*)$/.exec(q.headers.range || ''),
      a = m ? (m[1] ? +m[1] : size - +m[2]) : 0,
      b = m && m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    r.writeHead(m ? 206 : 200, {
      ...headers,
      'content-type': /\.m?js$/.test(f) ? 'text/javascript' : TYPES[path.extname(f)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'accept-ranges': 'bytes',
      'content-length': b - a + 1,
      ...(m ? { 'content-range': `bytes ${a}-${b}/${size}` } : {}),
    });
    return fs.createReadStream(f, { start: a, end: b }).pipe(r);
  })
  .listen(0);
await new Promise((f) => srv.once('listening', f));

const rows = [];
const check = (ok, text) => {
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${text}`);
  console.log(rows.at(-1));
};
// four programs of the catalog that start together (at most 2 Workers are kept from the round before)
const sums = (b) =>
  `cat /etc/*.conf /etc/passwd | ${b}sort | ${b}sha256sum | ${b}sort | ${b}sha256sum | ${b}cut -c1-64`;

/** One browser of its own, `ROUNDS` pipelines. `lost` counts the Workers that failed under a program, as inkwasi.js does. */
async function visit(name, h) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
  const c = await pw[NAME].launchPersistentContext(dir, {});
  try {
    const p = await c.newPage();
    const CL = []; p.on('console', (m) => { const t = m.text(); if (/^\[inkwasi\]/.test(t)) CL.push(t); });
    await p.goto(`http://localhost:${srv.address().port}/index.html?engine=unkernel&net=0&wasiprof=1`);
    // twice: the first page of a new browser has no service worker yet, so it is not isolated
    for (const again of [false, true]) {
      if (again) await p.reload();
      await p.waitForFunction(() => window.__uk?.sh, null, { timeout: 240000, polling: 200 });
    }
    const run = (cmd) =>
      p.evaluate(async (x) => {
        const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', x], { user: 'root', timeout: 120000 });
        return (r.stdout + r.stderr).trim();
      }, cmd);
    await p.waitForFunction(() => /: dash/.test(window.__uk.sh), null, { timeout: 60000 });
    await p.waitForTimeout(25000);
    for (const c of ['grep root /etc/passwd', '/usr/local/bin/coreutils true', '/usr/local/bin/wc -l /etc/passwd']) { CL.length = 0;
      await run(c); await run(c);
      // the calls go through the inkwasi Worker in the page's own scope? log lives on the page

      const t = performance.now(); for (let i = 0; i < 20; i++) await run(c); const ms = (performance.now() - t) / 20;
      const log = [];
      const per = {}; for (const [n, nr] of log) per[nr] = (per[nr] || 0) + 1;
      console.log('ZZ ' + c + ': ' + ms.toFixed(1) + ' ms per run (sh -c + program), bridge calls per run ' + (log.length / 10) + ' ' + JSON.stringify(Object.fromEntries(Object.entries(per).map(([k, v]) => [k, v / 10]))));
      for (const l of CL.filter((l) => !/ IO /.test(l)).slice(-5)) console.log('   ' + l.slice(0, 400));
    }
  } finally { await c.close(); }
}
headers = REAL_HEADERS;
await visit('x', 'x');
srv.closeAllConnections();
srv.close();
