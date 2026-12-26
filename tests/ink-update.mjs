// INK-UPDATE-OSC: `inkupdate` typed in the shell installs the site's newer version (the Settings > Update "Update now" path) and reloads.
// The page is visited and installed (service worker), then the site gets a newer build (here: this tree with index.html naming
// app.js?v=N+1, so every other file is the same). Checks: before that, inkupdate says "newest" and does not reload; the
// installed copy stays old on its own (cache first); an escape sequence printed by any text (a forged code) does nothing;
// offline (the site answers 503) keeps the old version with a clear message; then inkupdate loads the new build and the
// shell starts again. Ends with === SUMMARY ===.   usage: BROWSER=chromium|webkit node tests/ink-update.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const pwm = await import(process.env.PW || 'playwright'),
  pw = pwm.default || pwm;
const NAME = process.env.BROWSER === 'webkit' ? 'webkit' : 'chromium';
const root = path.resolve('.');
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
const OLDV = +/app\.js\?v=(\d+)/.exec(fs.readFileSync('index.html', 'utf8'))[1],
  NEWV = OLDV + 1;
let site = 'old', // old | new | down
  served = 0;
const srv = http
  .createServer((q, r) => {
    const u = new URL(q.url, 'http://x'),
      f = path.join(root, decodeURIComponent(u.pathname).replace(/\/$/, '/index.html'));
    if (site === 'down') {
      r.writeHead(503, REAL_HEADERS);
      r.end();
      return;
    }
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      r.writeHead(404, REAL_HEADERS);
      r.end();
      return;
    }
    served++;
    let all = fs.readFileSync(f);
    if (site === 'new' && /index\.html$/.test(f))
      all = Buffer.from(all.toString('utf8').replace(`app.js?v=${OLDV}`, `app.js?v=${NEWV}`));
    const head = {
      ...REAL_HEADERS,
      'content-type': TYPES[path.extname(f)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'accept-ranges': 'bytes',
    };
    // the engine reads the Alpine image in pieces
    const m = /^bytes=(\d*)-(\d*)$/.exec(q.headers.range || '');
    const a = m ? (m[1] ? +m[1] : all.length - +m[2]) : 0,
      b = m && m[1] && m[2] ? Math.min(+m[2], all.length - 1) : all.length - 1;
    if (m) head['content-range'] = `bytes ${a}-${b}/${all.length}`;
    r.writeHead(m ? 206 : 200, { ...head, 'content-length': b - a + 1 });
    r.end(q.method === 'HEAD' ? undefined : all.subarray(a, b + 1));
  })
  .listen(0);
await new Promise((r) => srv.once('listening', r));
const URL0 = `http://localhost:${srv.address().port}/index.html?engine=unkernel&net=0`;
const rows = [],
  fails = [];
const check = (name, ok, note = '') => {
  rows.push(`| ${name} | ${ok ? 'yes' : 'NO'} | ${note} |`);
  if (!ok) fails.push(`${name}: ${note}`);
  console.log(rows.at(-1));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a profile of its own: WebKit keeps no service worker in a private window
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkupd-'));
const c = await pw[NAME].launchPersistentContext(dir, {});
const p = c.pages()[0] || (await c.newPage());
p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
const text = () =>
  p.evaluate(() => {
    const bb = term.buffer.active;
    let s = '';
    for (let i = 0; i < bb.length; i++) {
      const l = bb.getLine(i);
      if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
    }
    return s;
  });
/** The page of app.js?v=ver has a shell prompt: seconds it took. */
async function booted(ver) {
  const t0 = Date.now();
  await p.waitForFunction((v) => document.querySelector(`script[src="app.js?v=${v}"]`), ver, { timeout: 90000 });
  await p.evaluate(() => {
    if (!window.w) document.getElementById('start')?.click();
  });
  while (Date.now() - t0 < 300000) {
    const s = await text().catch(() => '');
    if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(s)) break;
    await sleep(500);
  }
  await sleep(2000);
  return ((Date.now() - t0) / 1000).toFixed(1);
}
let k = 0;
const sh = async (cmd, ms = 120000) => {
  const id = 'u' + ++k;
  await p.evaluate(() => term.clear());
  // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
  await p.evaluate((x) => send(x), `${cmd}; echo ${id}""-END\r`);
  const e = Date.now();
  while (Date.now() - e < ms) {
    const s = await text().catch(() => '');
    if (s.includes(id + '-END')) return s;
    await sleep(100);
  }
  return null;
};
const short = (s) =>
  (s || 'hang')
    .replace(/[\s~⇒]+$/, '')
    .slice(-200)
    .replace(/\n/g, ' / ');
const mark = () => p.evaluate(() => (window.__mark = 1));
const marked = () => p.evaluate(() => window.__mark === 1).catch(() => false);
try {
  await p.goto(URL0, { timeout: 60000 });
  const s0 = await booted(OLDV);
  await mustBeIsolated(p);
  const ctl = await p.evaluate(() =>
    navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller || 'ready, no controller yet'),
  );
  check(`build ${OLDV} boots, installed by the service worker`, ctl === true, `${s0} s, controller ${ctl}`);
  // the first visit's page came from the network before the service worker was there: one reload installs it (as on a device)
  await p.reload({ timeout: 60000 });
  await booted(OLDV);
  check('inkupdate installed', /X=\/\S+inkupdate/.test((await sh('echo X=$(command -v inkupdate)', 30000)) || ''));
  await mark();
  const same = await sh('inkupdate; echo C=$?', 60000);
  check(
    'no newer build: "newest version", exit 0, no reload',
    /newest version \(build \d+\)[\s\S]*C=0/.test(same || '') && (await marked()),
    short(same),
  );
  site = 'new';
  // a reload (no inkupdate) keeps the installed copy: nothing downloads without the person's ask
  await p.reload({ timeout: 60000 });
  const r0 = await booted(OLDV).catch(() => 'none');
  check('the site has a newer build; a reload stays on the installed one', r0 !== 'none', `${r0} s`);
  await mark();
  // forged: a code printed by any text (cat of a file) and a request printed the same way start nothing
  const fake = Buffer.from('go:' + '0'.repeat(32)).toString('base64'),
    req = Buffer.from('/tmp/.inkupdate.1').toString('base64');
  await sh(
    `printf '\\033]1337;InkUpdate=${req}\\a'; sleep 1; printf '\\033]1337;InkUpdate=${fake}\\a'; sleep 4`,
    30000,
  );
  check('a forged code (escape sequence in printed text) starts no update', await marked());
  site = 'down';
  const off = await sh('inkupdate; echo C=$?', 60000);
  check(
    'offline: clear message, exit 1, old version kept',
    /Could not update[\s\S]*installed version is kept[\s\S]*C=1/.test(off || '') && (await marked()),
    short(off),
  );
  site = 'new';
  served = 0;
  const t0 = Date.now();
  await p.evaluate((x) => send(x), 'inkupdate\r');
  const s1 = await booted(NEWV).catch((e) => `none: ${String(e.message).slice(0, 80)}`);
  const last = await p.evaluate(() => sessionStorage.getItem('upd-last')).catch(() => null);
  check(
    `inkupdate: build ${NEWV} loads and the shell starts`,
    !/^none/.test(s1) && !(await marked()),
    `${((Date.now() - t0) / 1000).toFixed(1)} s to a prompt, ${last}, ${served} requests`,
  );
  // the new build is the installed one now: with the site back on the old build, a reload still gives the new one
  site = 'old';
  await p.reload({ timeout: 60000 });
  const r1 = await booted(NEWV).catch(() => 'none');
  check(`the installed copy is build ${NEWV} now (a reload, the site on ${OLDV})`, r1 !== 'none', `${r1} s`);
} catch (e) {
  check('run', false, String(e.message || e).slice(0, 200));
}
console.log(`\n=== SUMMARY ===\n${NAME}: INK-UPDATE-OSC, inkupdate in the shell\n| check | ok | note |\n|---|---|---|`);
for (const r of rows) console.log(r);
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
await c.close().catch(() => {});
fs.rmSync(dir, { recursive: true, force: true });
srv.close();
process.exit(fails.length ? 1 : 0);
