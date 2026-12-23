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
    await p.goto(`http://localhost:${srv.address().port}/index.html?engine=unkernel&net=0`);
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
    // until then the tools of the start are BusyBox's
    await p.waitForFunction(() => /: dash/.test(window.__uk.sh), null, { timeout: 60000 });
    await p.waitForTimeout(3000);
    const want = await run(sums('/bin/busybox '));
    const wrong = [],
      times = [];
    for (let i = 0; i < ROUNDS; i++) {
      const t = performance.now(),
        got = await run(sums(''));
      times.push(performance.now() - t);
      if (got !== want) wrong.push(got.slice(0, 300) || '(nothing)');
    }
    const x = await p.evaluate(() => {
      const { programs, lost, restarts, shared } = window.__uk.inkwasi;
      return { programs, lost: lost || 0, restarts: restarts || 0, shared, sw: !!navigator.serviceWorker.controller };
    });
    times.sort((a, b) => a - b);
    const ms = `median ${times[times.length >> 1].toFixed(0)} ms, slowest ${times.at(-1).toFixed(0)} ms`;
    for (const w of new Set(wrong)) console.log(`  should be ${want}, is ${w}`);
    check(want.length === 64 && x.shared && x.sw, `${name}: isolated page, with its service worker`);
    const told = await run('cat /run/inksoc-wasi-up');
    const line = `program Workers: ${x.restarts} started again, 0 given up; service worker: yes; isolated by: ${h}`;
    check(told === line, `${name}: the guest can read it: ${told}`);
    check((await run('grep -c inksoc-wasi-up /usr/local/bin/inkcheck')) !== '0', `${name}: inkcheck shows it`);
    const app = /app\.js\?v=(\d+)/.exec(fs.readFileSync(path.join(root, 'index.html'), 'utf8'))[1],
      told2 = await run('su nobody -s /bin/sh -c "cat /run/inksoc-app"');
    check(told2 === app, `${name}: /run/inksoc-app is this page's app number for anyone: ${told2} (app ${app})`);
    check(!wrong.length, `${name}: ${wrong.length} of ${ROUNDS} pipelines wrong, ${ms}`);
    check(!x.lost, `${name}: ${x.lost} first tries failed in ${x.programs} programs, ${x.restarts} started again`);
  } finally {
    await c.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
for (const [name, h] of [
  ['headers from sw.js', {}],
  ['headers from the site', REAL_HEADERS],
]) {
  headers = h;
  await visit(name, name.replace('headers from ', '')).catch((e) =>
    check(false, `${name}: ${String(e.message).split('\n')[0]}`),
  );
}
srv.close();
srv.closeAllConnections();
const bad = rows.filter((r) => r.startsWith('FAIL')).length;
console.log(
  [
    '=== SUMMARY ===',
    `WORKER-START [${NAME}], ${ROUNDS} rounds`,
    ...rows,
    `RESULT ${bad ? 'FAIL' : 'OK'} ${rows.length - bad}/${rows.length}`,
  ].join('\n'),
);
process.exitCode = bad ? 1 : 0;
