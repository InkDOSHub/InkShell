// SW-SWITCH: the first start after a version with a new sw.js. An older version's page (OLD_ROOT, app 529: sw.js v=21, the programs' Worker
// v=45) is visited, then the site has this tree. The programs must work: /bin/sh becomes dash in seconds. Before the repair the request for
// the Worker's file was lost while the service worker was replaced, and inksh gave up after 30 s (app 530 and 531, Chromium).
// usage: OLD_ROOT=../old BROWSER=chromium|webkit ROUNDS=4 node tests/sw-switch.mjs     (NEW_ROOT: another tree, to see it fail)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const pw = await import(process.env.PW || 'playwright');
const NAME = process.env.BROWSER === 'webkit' ? 'webkit' : 'chromium',
  N = +(process.env.ROUNDS || 4),
  LIMIT = 15;
const OLD = path.resolve(process.env.OLD_ROOT),
  NEW = path.resolve(process.env.NEW_ROOT || '.');
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
let root = OLD,
  lost = 0;
const srv = http
  .createServer((q, r) => {
    const u = new URL(q.url, 'http://x'),
      f = path.join(root, decodeURIComponent(u.pathname).replace(/\/$/, '/index.html'));
    if (u.pathname === '/never.js') {
      lost++;
      return;
    } // no answer, ever
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      r.writeHead(404, REAL_HEADERS);
      r.end();
      return;
    }
    r.writeHead(200, {
      ...REAL_HEADERS,
      'content-type': TYPES[path.extname(f)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    r.end(q.method === 'HEAD' ? undefined : fs.readFileSync(f));
  })
  .listen(0);
await new Promise((r) => srv.once('listening', r));
const URL0 =
  `http://localhost:${srv.address().port}/index.html?engine=unkernel&net=0` +
  (NAME === 'chromium' ? '&swapdisk=1&dataopfs=1' : '');
const rows = [];
const check = (ok, text) => {
  rows.push(`${ok ? 'OK  ' : 'FAIL'} ${text}`);
  console.log(rows.at(-1));
};
const verOf = (dir) => /app\.js\?v=(\d+)/.exec(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'))[1];
const swOf = (dir) => /sw\.js\?v=(\d+)/.exec(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'))[1];

/** Waits until this start has chosen /bin/sh: seconds since the page's own beginning. */
async function started(p, ver) {
  await p.waitForFunction(
    (v) => document.querySelector(`script[src="app.js?v=${v}"]`) && typeof w !== 'undefined',
    ver,
    { timeout: 60000 },
  );
  await p.evaluate(() => {
    if (!w) document.getElementById('start').click();
  });
  await p.waitForFunction(() => window.__uk && __uk.sh, null, { timeout: 90000, polling: 100 }).catch(() => {});
  await mustBeIsolated(p);
  return p.evaluate(() => ({
    s: +(performance.now() / 1000).toFixed(1),
    sh: String(__uk.sh),
    restarts: __uk.inkwasi?.restarts || 0,
  }));
}
const good = (x) => /: dash/.test(x.sh) && x.s < LIMIT;
const show = (l) => l.map((x) => (/: dash/.test(x.sh) ? `${x.s}s` : `${x.s}s ${x.sh.slice(0, 40)}`)).join(', ');

const browser = await pw[NAME].launch();
try {
  const visit = async () => {
    root = OLD;
    const c = await browser.newContext(),
      p = await c.newPage();
    await p.goto(URL0);
    await started(p, verOf(OLD));
    await p.waitForTimeout(6000);
    root = NEW;
    return { c, p };
  };
  const by = { reload: [], button: [] };
  let sws = [];
  for (let i = 0; i < N; i++)
    for (const how of ['reload', 'button']) {
      const { c, p } = await visit();
      if (how === 'reload') await p.reload();
      else await p.evaluate(() => document.getElementById('upd-btn').click()); // Settings > Update now
      by[how].push(await started(p, verOf(NEW)));
      await p.waitForTimeout(3000);
      if (how === 'reload') {
        // the page is closed, then opened again: now the new service worker answers
        await p.close();
        await new Promise((r) => setTimeout(r, 2000));
        const q = await c.newPage();
        await q.goto(URL0);
        const x = await started(q, verOf(NEW));
        sws.push({ ...x, v: await q.evaluate(() => navigator.serviceWorker.controller?.scriptURL.split('=').pop()) });
      }
      await c.close();
    }
  check(
    by.reload.every(good),
    `${verOf(OLD)} -> ${verOf(NEW)}, page loaded again: /bin/sh is dash after ${show(by.reload)} (limit ${LIMIT} s)`,
  );
  check(by.button.every(good), `${verOf(OLD)} -> ${verOf(NEW)}, Settings > Update: ${show(by.button)}`);
  const vs = sws.map((x) => x.v).join(', '),
    mine = swOf(NEW);
  check(
    sws.every((x) => good(x) && x.v === mine),
    `closed and opened again: ${show(sws)}, service worker v=${vs} (this tree's: ${mine})`,
  );
  // the net under it: the files of the first two program Workers (the program's and the spare one's) never come
  const c = await browser.newContext(),
    p = await c.newPage();
  root = NEW;
  await p.addInitScript(() => {
    let n = 2;
    const Real = Worker;
    window.Worker = class extends Real {
      constructor(u, o) {
        super(/inkwasi-worker/.test(u) && n-- > 0 ? '/never.js' : u, o);
      }
    };
  });
  await p.goto(URL0);
  const x = await started(p, verOf(NEW));
  const again = lost > 0 && x.restarts > 0 && /: dash/.test(x.sh) && x.s < 25;
  check(again, `a Worker's file that never comes (${lost} asked): started again ${x.restarts} time(s), ${show([x])}`);
  await c.close();
} catch (e) {
  check(false, 'error: ' + String((e && e.message) || e).split('\n')[0]);
}
await browser.close();
srv.close();
srv.closeAllConnections();
const bad = rows.filter((r) => r.startsWith('FAIL')).length;
console.log(
  [
    '=== SUMMARY ===',
    `SW-SWITCH [${NAME}], ${N} rounds`,
    ...rows,
    `RESULT ${bad ? 'FAIL' : 'OK'} ${rows.length - bad}/${rows.length}`,
  ].join('\n'),
);
process.exitCode = bad ? 1 : 0;
