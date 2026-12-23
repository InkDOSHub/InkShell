// SW-SWITCH: the first start after a version with a new sw.js. An older version's page (OLD_ROOT, app 529: sw.js v=21, the programs' Worker
// v=45) is visited, then the site has this tree. The programs must work: /bin/sh becomes dash in seconds. Before the repair the request for
// the Worker's file was lost while the service worker was replaced, and inksh gave up after 30 s (app 530 and 531, Chromium).
// usage: OLD_ROOT=../old BROWSER=chromium|webkit ROUNDS=4 node tests/sw-switch.mjs     (NEW_ROOT: another tree, to see it fail;
//        CASES=reload,button,lost,retry: only these). Each start is a line with its seconds; one that hangs prints what the page knows.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const pw = await import(process.env.PW || 'playwright');
const NAME = process.env.BROWSER === 'webkit' ? 'webkit' : 'chromium',
  N = +(process.env.ROUNDS || 4),
  LIMIT = 10;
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
    const all = fs.readFileSync(f),
      head = {
        ...REAL_HEADERS,
        'content-type': TYPES[path.extname(f)] || 'application/octet-stream',
        'cache-control': 'no-cache',
        'accept-ranges': 'bytes',
      };
    // the engine reads the Alpine image in pieces; without them the first start fails ("does not support Range requests")
    const m = /^bytes=(\d*)-(\d*)$/.exec(q.headers.range || '');
    const a = m ? (m[1] ? +m[1] : all.length - +m[2]) : 0,
      b = m && m[1] && m[2] ? Math.min(+m[2], all.length - 1) : all.length - 1;
    if (m) head['content-range'] = `bytes ${a}-${b}/${all.length}`;
    r.writeHead(m ? 206 : 200, { ...head, 'content-length': b - a + 1 });
    r.end(q.method === 'HEAD' ? undefined : all.subarray(a, b + 1));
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

const T0 = Date.now(),
  step = (t) => console.log(`${((Date.now() - T0) / 1000).toFixed(1).padStart(6)} s  ${t}`);
/** The answer of `job`, or an error that names the step after `s` seconds: page.evaluate has no limit of its own. */
const within = (s, name, job) => {
  let timer;
  const late = new Promise((_, no) => {
    timer = setTimeout(() => no(new Error(`${name}: no answer in ${s} s`)), s * 1000);
  });
  return Promise.race([job, late]).finally(() => clearTimeout(timer));
};
const heard = []; // the page's console and errors
const know = () =>
  navigator.serviceWorker.getRegistration().then((g) => {
    const v = (x) => x && x.scriptURL.split('=').pop() + ' ' + x.state;
    const { sh, bootStep, wasi, wasiSteps, inkwasi } = window.__uk || {};
    const sw = [v(navigator.serviceWorker.controller), v(g?.installing), v(g?.waiting), v(g?.active)];
    return JSON.stringify({ sw, sh, bootStep, wasi, wasiSteps, inkwasi, isolated: crossOriginIsolated });
  });

/** A browser with a profile of its own: WebKit keeps no service worker and no files in a private window. */
async function profile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-'));
  const c = await within(60, 'browser', pw[NAME].launchPersistentContext(dir, {}));
  c.on('page', (p) => {
    p.on('console', (m) => heard.push(m.text().slice(0, 200)));
    p.on('pageerror', (e) => heard.push('error: ' + e.message));
  });
  const end = async () => {
    await within(30, 'close', c.close()).catch((e) => step(e.message));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { c, p: await c.newPage(), end };
}

/** Waits until this start has chosen /bin/sh: seconds since the page's own beginning. */
async function started(p, ver, name) {
  try {
    await p.waitForFunction(
      (v) => document.querySelector(`script[src="app.js?v=${v}"]`) && typeof w !== 'undefined',
      ver,
      { timeout: 60000 },
    );
    const click = () => {
      if (!w) document.getElementById('start').click();
    };
    await within(20, 'the start button', p.evaluate(click));
    await p.waitForFunction(() => window.__uk && __uk.sh, null, { timeout: 90000, polling: 100 });
    await within(20, 'isolated', mustBeIsolated(p));
    const x = await within(
      20,
      'the times',
      p.evaluate(() => ({
        s: +(performance.now() / 1000).toFixed(1),
        sh: String(__uk.sh),
        restarts: __uk.inkwasi?.restarts || 0,
        engines: window.__engines, // the case 'retry'
      })),
    );
    step(`${name}: app ${ver}, ${show([x])}`);
    heard.length = 0;
    return x;
  } catch (e) {
    const what = String(e.message || e).split('\n')[0];
    step(`${name}: app ${ver} did not start: ${what}`);
    step('  page: ' + (await within(10, 'page', p.evaluate(know)).catch((x) => x.message)));
    // the first lines say why, the last ones where it stands
    for (const t of heard.length > 24 ? [...heard.slice(0, 16), '...', ...heard.slice(-8)] : heard)
      step('  console: ' + t);
    heard.length = 0;
    return { s: 0, sh: what, restarts: 0 };
  }
}
const good = (x) => /: dash/.test(x.sh) && x.s < LIMIT;
const show = (l) => l.map((x) => (/: dash/.test(x.sh) ? `${x.s}s` : `${x.s}s ${x.sh.slice(0, 40)}`)).join(', ');

const cases = (process.env.CASES || 'reload,button,lost,retry').split(',');
try {
  const by = { reload: [], button: [] },
    again = [],
    from = `${verOf(OLD)} -> ${verOf(NEW)}`;
  for (let i = 1; i <= N; i++)
    for (const how of ['reload', 'button'].filter((x) => cases.includes(x))) {
      root = OLD;
      const { c, p, end } = await profile();
      await p.goto(URL0, { timeout: 60000 });
      const first = await started(p, verOf(OLD), `${i} ${how}: the old page`);
      await p.waitForTimeout(5000);
      root = NEW;
      if (!/: dash/.test(first.sh)) by[how].push(first);
      else {
        if (how === 'reload') await p.reload({ timeout: 60000 });
        // Settings > Update now
        else
          await within(
            20,
            'the button',
            p.evaluate(() => document.getElementById('upd-btn').click()),
          );
        by[how].push(await started(p, verOf(NEW), `${i} ${how}: the new page`));
        await p.waitForTimeout(3000);
        if (how === 'reload') {
          // the page is closed, then opened again: now the new service worker answers
          const q = await c.newPage();
          await within(30, 'closing the page', p.close());
          await new Promise((r) => setTimeout(r, 2000));
          await q.goto(URL0, { timeout: 60000 });
          const x = await started(q, verOf(NEW), `${i} ${how}: opened again`);
          const v = () => navigator.serviceWorker.controller?.scriptURL.split('=').pop();
          again.push({ ...x, v: await within(20, 'the service worker', q.evaluate(v)) });
        }
      }
      await end();
    }
  if (cases.includes('reload')) {
    const vs = again.map((x) => x.v).join(', '),
      mine = swOf(NEW),
      text = `${from}, page loaded again: /bin/sh is dash after ${show(by.reload)} (limit ${LIMIT} s)`;
    check(by.reload.every(good), text);
    const ok = again.length > 0 && again.every((x) => good(x) && x.v === mine);
    check(ok, `closed and opened again: ${show(again)}, service worker v=${vs} (this tree's: ${mine})`);
  }
  if (cases.includes('button')) check(by.button.every(good), `${from}, Settings > Update: ${show(by.button)}`);
  if (cases.includes('lost')) {
    // the net under it: the files of the first two program Workers (the program's and the spare one's) never come
    root = NEW;
    const { p, end } = await profile();
    await p.addInitScript(() => {
      let n = 2;
      const Real = Worker;
      window.Worker = class extends Real {
        constructor(u, o) {
          super(/inkwasi-(start|worker)/.test(u) && n-- > 0 ? '/never.js' : u, o);
        }
      };
    });
    await p.goto(URL0, { timeout: 60000 });
    const x = await started(p, verOf(NEW), 'lost');
    const ok = lost > 0 && x.restarts > 0 && /: dash/.test(x.sh) && x.s < 25;
    check(ok, `a Worker's file that never comes (${lost} asked): started again ${x.restarts} time(s), ${show([x])}`);
    await end();
  }
  if (cases.includes('retry')) {
    // a start of Linux that fails is tried again in the same page. The engine's Worker gets our code in front of its own, in WebKit
    // always, here everywhere (ukgc=worker): put in twice it did not parse, and no second try could work (until app 531)
    root = NEW;
    const { p, end } = await profile();
    await p.addInitScript(() => {
      window.__engines = 0;
      const Real = Worker;
      window.Worker = class extends Real {
        constructor(u, o) {
          super(o?.name === 'unkernel' && ++__engines === 1 ? '/none.js' : u, o);
        }
      };
    });
    await p.goto(URL0 + '&ukgc=worker', { timeout: 60000 });
    const x = await started(p, verOf(NEW), 'retry');
    const ok = x.engines === 2 && /: dash/.test(x.sh) && x.s < 25;
    check(ok, `the engine's Worker fails once: Linux starts at the second try in the same page: ${show([x])}`);
    await end();
  }
} catch (e) {
  check(false, 'error: ' + String((e && e.message) || e).split('\n')[0]);
}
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
