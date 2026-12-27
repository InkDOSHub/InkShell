// INK-UPDATE-OSC: the page updates with nobody at the device. Part 1, `inkupdate` typed in the shell: the page keeps a 128-bit code in
// /run/inksoc-updkey (root only); the command sends it back and the page runs Settings > Update's path, then reloads. Checks: no newer
// build = "already latest", no reload; a reload alone stays on the installed copy; an escape sequence with no code or a wrong code
// does nothing (silence); offline (site 503) keeps the old copy; then inkupdate loads the newer build (this tree with index.html
// naming app.js?v=N+1) and the code changes. Part 2, sw.js UPD_MIN (owner 26/12): (a) an installed old build gets the new sw.js and
// two reloads give the new build, no tap; (b) a copy at UPD_MIN fetches nothing when sw.js is installed again; (c) UPD_MIN above
// what the site has refreshes once per install, no loop. D547: inkupdate from a shell with no console (as over SSH) gets the
// answer there, with no escape bytes. Ends with === SUMMARY ===.
// usage: BROWSER=chromium|webkit node tests/ink-update.mjs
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
const CUR = +/app\.js\?v=(\d+)/.exec(fs.readFileSync('index.html', 'utf8'))[1],
  MIN = +/^const UPD_MIN = (\d+);/m.exec(fs.readFileSync('sw.js', 'utf8'))[1];
// what the site serves: the page's app.js number, sw.js's UPD_MIN, a tail that makes sw.js another file, or down (503)
const site = { page: CUR, min: MIN, swTail: '', down: false, wlTail: '' }; // wlTail: SEC-INVENTORY2, a new vendor/wland/engine.mjs
let asked = 0, // requests of an update (x-ink-update header): Settings > Update, inkupdate, sw.js UPD_MIN
  askedPage = 0; // of them, the page itself (one per refresh)
const srv = http
  .createServer((q, r) => {
    const u = new URL(q.url, 'http://x'),
      f = path.join(root, decodeURIComponent(u.pathname).replace(/\/$/, '/index.html'));
    if (q.headers['x-ink-update']) {
      asked++;
      if (/\/(index\.html)?$/.test(u.pathname)) askedPage++;
    }
    if (site.down) {
      r.writeHead(503, REAL_HEADERS);
      r.end();
      return;
    }
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      r.writeHead(404, REAL_HEADERS);
      r.end();
      return;
    }
    let all = fs.readFileSync(f);
    if (/index\.html$/.test(f) && site.page !== CUR)
      all = Buffer.from(all.toString('utf8').replace(`app.js?v=${CUR}"`, `app.js?v=${site.page}"`));
    if (/\/vendor\/wland\/engine\.mjs$/.test(f) && site.wlTail) all = Buffer.concat([all, Buffer.from(site.wlTail)]);
    if (/\/sw\.js$/.test(f))
      all = Buffer.from(
        all.toString('utf8').replace(/^const UPD_MIN = \d+;/m, `const UPD_MIN = ${site.min};`) + site.swTail,
      );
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

/** A browser profile of its own (WebKit keeps no service worker in a private window), and the helpers on its page. */
async function profile() {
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
  /** The page of app.js?v=ver has a shell prompt: seconds it took, or 'none'. */
  const booted = async (ver) => {
    const t0 = Date.now();
    try {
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
    } catch (e) {
      return 'none';
    }
  };
  /** Types into the shell: send is the page terminal's input function (app/terminal.js). */
  const type = (x) =>
    // biome-ignore lint/correctness/noUndeclaredVariables: page global
    p.evaluate((y) => send(y), x);
  let k = 0;
  const sh = async (cmd, ms = 120000) => {
    const id = 'u' + ++k;
    await p.evaluate(() => term.clear());
    await type(`${cmd}; echo ${id}""-END\r`);
    const e = Date.now();
    while (Date.now() - e < ms) {
      const s = await text().catch(() => '');
      if (s.includes(id + '-END')) return s;
      await sleep(100);
    }
    return null;
  };
  /** Waits for the page's own answer line after a command (it may come after the prompt). */
  const line = async (re, ms = 30000) => {
    const e = Date.now();
    while (Date.now() - e < ms) {
      const m = re.exec(await text().catch(() => ''));
      if (m) return m[0];
      await sleep(200);
    }
    return null;
  };
  const mark = () => p.evaluate(() => (window.__mark = 1));
  const marked = () => p.evaluate(() => window.__mark === 1).catch(() => false);
  // the newest service worker of this page is installed (waiting or active)
  const installed = () =>
    p
      .waitForFunction(
        () => navigator.serviceWorker.getRegistration().then((g) => !!g && !g.installing && !!(g.waiting || g.active)),
        null,
        { timeout: 60000, polling: 200 },
      )
      .then(
        () => true,
        () => false,
      );
  const end = async () => {
    await c.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { p, booted, type, sh, line, mark, marked, installed, end };
}
const key =
  'K=$(cat /run/inksoc-updkey 2>/dev/null || sudo cat /run/inksoc-updkey); M=$(stat -c %a /run/inksoc-updkey); echo "KEY=$K MODE=$M"';
const keyOf = (s) => /KEY=([0-9a-f]{32}) MODE=(\d+)/.exec(s || '') || [];

try {
  // ---- part 1: inkupdate
  {
    const { p, booted, type, sh, line, mark, marked, end } = await profile();
    await p.goto(URL0, { timeout: 60000 });
    const s0 = await booted(CUR);
    await mustBeIsolated(p);
    // the first visit's page came from the network before the service worker was there: one reload installs it (as on a device)
    await p.reload({ timeout: 60000 });
    await booted(CUR);
    check(`build ${CUR} boots and is installed (service worker)`, s0 !== 'none', `${s0} s`);
    const [, k1, mode] = keyOf(await sh(key, 30000));
    check('the code: 32 hex in /run/inksoc-updkey, mode 600 (root only)', !!k1 && mode === '600', `mode ${mode}`);
    await mark();
    await sh('inkupdate', 30000);
    const same = await line(/inkupdate: already latest \(build \d+\)/);
    const [, k2] = keyOf(await sh(key, 30000));
    check(
      'no newer build: "already latest", no reload; the code changed',
      !!same && (await marked()) && !!k2 && k2 !== k1,
      same || '',
    );
    // D547 INKUPDATE-SSH: from a shell with no console (as over SSH): the sequence goes to /dev/hvc0, never to that shell's
    // output, and the page's answer is printed there
    const far = await sh(
      '( setsid inkupdate < /dev/null > /tmp/iu.out 2>&1; echo RC=$? > /tmp/iu.rc; true ); cat /tmp/iu.rc; ' +
        'echo ESC=$(tr -dc "\\033\\007" < /tmp/iu.out | wc -c); sed "s/^/OUT: /" /tmp/iu.out; rm -f /tmp/iu.out /tmp/iu.rc',
      90000,
    );
    const [, k2b] = keyOf(await sh(key, 30000));
    check(
      'no console (setsid, as over SSH): the page answers there, no escape bytes in its output, the code changed',
      /RC=0/.test(far || '') &&
        /ESC=0\b/.test(far || '') &&
        /OUT: inkupdate: already latest \(build \d+\)/.test(far || '') &&
        (await marked()) &&
        !!k2b &&
        k2b !== k2,
      (far || 'hang').match(/RC=\d+|ESC=\d+|OUT: inkupdate: [^\n]*/g)?.join('; ') || '',
    );
    // SEC-INVENTORY2: a file without ?v= (wland's own imports) is kept by sw.js; a new copy on the site stays unseen until an update
    const wl = () =>
      p.evaluate(() =>
        fetch('vendor/wland/engine.mjs')
          .then((r) => r.text())
          .then((t) => t.slice(-40))
          .catch((e) => 'ERR ' + e.message),
      );
    // the kept copy is put in sw.js's cache directly (under its path, as fresh() keeps it), so "before" does not depend on whether this
    // page was controlled at its first fetch (CI Chromium, run 52044237903: it was not, and both reads went to the network)
    const seeded = await p.evaluate(async () => {
      await navigator.serviceWorker.ready;
      for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100));
      const u = new URL('vendor/wland/engine.mjs', location.href).href;
      const old = await fetch(u + '?upd=seed', { cache: 'no-store', headers: { 'x-ink-update': '1' } }).then((r) =>
        r.text(),
      );
      await (await caches.open('inkshell-files-1')).put(
        u,
        new Response(old, { headers: { 'content-type': 'text/javascript' } }),
      );
      return !!navigator.serviceWorker.controller;
    });
    site.wlTail = '\n// SEC-INVENTORY2 new copy\n';
    const wlBefore = await wl();
    site.page = CUR + 1;
    await p.reload({ timeout: 60000 });
    const r0 = await booted(CUR);
    check('the site has a newer build; a reload stays on the installed one', r0 !== 'none', `${r0} s`);
    await mark();
    const [, k3] = keyOf(await sh(key, 30000));
    // forged: an escape sequence printed by any text (cat of a file), with no code and with a wrong one
    const seq = (v) => `printf '\\033]1337;InkUpdate=%s\\a' '${Buffer.from(v).toString('base64')}'`;
    const wrong = (k3 || '0'.repeat(32)).replace(/./, (x) => (x === 'a' ? 'b' : 'a'));
    const forged = await sh(`${seq('')}; ${seq('0'.repeat(32))}; ${seq(wrong)}; sleep 5`, 30000);
    check(
      'no code / a wrong code: nothing happens, no message',
      (await marked()) && !/inkupdate:/.test(forged || '') && !(await line(/inkupdate: /, 2000)),
    );
    site.down = true;
    await sh('inkupdate', 30000);
    const off = await line(/inkupdate: Could not update[^\n]*/);
    check('offline: clear message, old version kept', !!off && (await marked()), off || '');
    site.down = false;
    const t0 = Date.now();
    await type('inkupdate\r');
    const up = await line(/inkupdate: updating to build \d+ \(\d+ new files\), reloading/);
    const s1 = await booted(CUR + 1);
    const [, k4] = keyOf(await sh(key, 30000));
    check(
      `inkupdate: build ${CUR + 1} loads and the shell starts; a new code`,
      !!up && s1 !== 'none' && !(await marked()) && !!k4 && k4 !== k3,
      `${((Date.now() - t0) / 1000).toFixed(1)} s to a prompt; ${up}`,
    );
    // the new build is the installed one now: with the site back on the old build, a reload still gives the new one
    site.page = CUR;
    await p.reload({ timeout: 60000 });
    const r1 = await booted(CUR + 1);
    check(`the installed copy is build ${CUR + 1} now (a reload, the site on ${CUR})`, r1 !== 'none', `${r1} s`);
    const wlAfter = await wl(),
      st = (t) => (t.includes('SEC-INVENTORY2') ? 'new' : 'old (kept copy)');
    check(
      'SEC-INVENTORY2: a file without ?v= (vendor/wland/engine.mjs) is old before the update and new after it',
      seeded && !wlBefore.includes('SEC-INVENTORY2') && wlAfter.includes('SEC-INVENTORY2'),
      `controlled: ${seeded}; before: ${st(wlBefore)}; after: ${st(wlAfter)}`,
    );
    site.wlTail = '';
    await end();
  }
  // ---- part 2: sw.js UPD_MIN
  {
    const OLD = MIN - 9; // an installed page from before UPD_MIN (its sw.js: no knob)
    Object.assign(site, { page: OLD, min: 0, swTail: '' });
    const { p, booted, installed, end } = await profile();
    await p.goto(URL0, { timeout: 60000 });
    await booted(OLD);
    await p.reload({ timeout: 60000 });
    await booted(OLD);
    await installed();
    Object.assign(site, { page: CUR, min: MIN });
    asked = 0;
    await p.reload({ timeout: 60000 }); // reload 1: the old copy, and the browser installs the new sw.js
    const st1 = await booted(OLD);
    const inst = await installed();
    const n1 = asked;
    await p.reload({ timeout: 60000 }); // reload 2: the new build from the cache, no tap
    const st2 = await booted(CUR);
    check(
      `(a) installed build ${OLD} + the new sw.js: reload 1 on ${OLD}, reload 2 on ${CUR}`,
      st1 !== 'none' && inst && st2 !== 'none',
      `${n1} update requests at install; ${st2} s`,
    );
    site.swTail = '\n// b\n';
    asked = 0;
    await p.reload({ timeout: 60000 });
    await booted(CUR);
    await installed();
    await sleep(2000);
    check(`(b) a copy at UPD_MIN ${MIN}: sw.js installed again, 0 update requests`, asked === 0, `${asked} requests`);
    Object.assign(site, { min: 99999, swTail: '\n// c\n' });
    askedPage = 0;
    for (let i = 0; i < 3; i++) {
      await p.reload({ timeout: 60000 });
      await booted(CUR);
      await installed();
    }
    await sleep(2000);
    check(
      '(c) UPD_MIN above what the site has: 3 reloads, one refresh, no loop',
      askedPage === 1,
      `${askedPage} page requests`,
    );
    await end();
  }
} catch (e) {
  check('run', false, String(e.message || e).slice(0, 200));
}
console.log(
  `\n=== SUMMARY ===\n${NAME}: INK-UPDATE-OSC, inkupdate and sw.js UPD_MIN\n| check | ok | note |\n|---|---|---|`,
);
for (const r of rows) console.log(r);
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
srv.close();
process.exit(fails.length ? 1 : 0);
