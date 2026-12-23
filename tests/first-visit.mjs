// FIRST-VISIT: what a visitor of the real sites gets at the first visit, after a reload, and in a later browser session.
// GitHub Pages cannot send the cross-origin isolation headers, and without them a page has no SharedArrayBuffer: each program
// goes through the service worker (the slow way). The Hub's /assets/endereco.js therefore sends a visitor of GitHub Pages to
// the Cloudflare copy, which has the headers. "stays" is the way that is left (?dev=1 keeps the browser on GitHub Pages).
// Every round uses a new browser profile per site. It only measures: red when a run is incomplete, never because of a slow number.
// Smaller is better. usage: LUA_TGZ=lua-5.4.6.tar.gz [ROUNDS=3] [BROWSER=webkit] [SITES='name=url ...'] node tests/first-visit.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as playwright from 'playwright';

const ROUNDS = +(process.env.ROUNDS || 3);
const BROWSER = process.env.BROWSER || 'webkit';
const SITES = (
  process.env.SITES ||
  'pages=https://inkdoshub.github.io/InkShell/index.html?engine=unkernel ' +
    'hub=https://hub.inkdos.workers.dev/InkShell/index.html?engine=unkernel ' +
    'stays=https://inkdoshub.github.io/InkShell/index.html?engine=unkernel&dev=1'
)
  .split(/\s+/)
  .map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]);
const LUA = fs.readFileSync(process.env.LUA_TGZ);
const VISITS = ['first', 'reload', 'later'];
const LOOP = 'i=0; while [ $i -lt 40 ]; do grep -c root /etc/passwd; i=$((i+1)); done';
const results = {};
let failed = 0;

const wait = (page, f, ms) => page.waitForFunction(f, null, { timeout: ms, polling: 50 });
const run = (page, cmd, ms = 600000) =>
  page.evaluate(
    async ([c, timeout]) => {
      const r = await window.__uk.vm.exec('/bin/sh', ['-lc', c], { user: 'root', timeout });
      return (r.stdout + r.stderr).trim();
    },
    [cmd, ms],
  );

// the page writes down by itself when each thing is there: ms since the navigation began
const WATCH = () => {
  if (window.top !== window.self) return;
  const seen = (window.__seen = { isolated: self.crossOriginIsolated, sab: typeof SharedArrayBuffer === 'function' });
  const look = (name, test) => {
    const id = setInterval(() => {
      let yes = false;
      try {
        yes = test();
      } catch (e) {}
      if (yes) {
        seen[name] = Math.round(performance.now());
        clearInterval(id);
      }
    }, 20);
  };
  look('controlled', () => !!navigator.serviceWorker.controller);
  look('prompt', () => ukBooted);
  look('programs', () => window.__uk.wasi === 'ready');
};

async function measure(page, t0) {
  await wait(page, () => window.__seen?.prompt > 0, 400000);
  await wait(page, () => window.__seen.programs > 0, 240000);
  await page.waitForTimeout(8000); // the page picks its shell and fetches the rest after the start
  const seen = await page.evaluate(() => ({
    ...window.__seen,
    isolatedNow: self.crossOriginIsolated,
    host: location.host,
    origin: performance.timeOrigin,
  }));
  seen.redirect = Math.round(seen.origin - t0); // from the visit to the page that stays
  delete seen.origin;
  seen.shell = await run(page, 'cat /run/inksoc-sh 2>/dev/null');
  const time = async (cmd) => {
    const t = Date.now();
    await run(page, cmd);
    return Date.now() - t;
  };
  await time(LOOP); // not counted: the program may still have to come over the network
  seen.loop = Math.min(await time(LOOP), await time(LOOP));
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    w.postMessage({ type: 'put', name: '/tmp/lua.tgz', file: new File([bytes], 'x') });
  }, LUA.toString('base64'));
  await run(page, `while [ "$(cat /tmp/lua.tgz 2>/dev/null | wc -c)" != ${LUA.length} ]; do sleep 1; done`, 60000);
  const text = await run(page, 'REALBENCH_TGZ=/tmp/lua.tgz realbench', 1200000);
  const line = /^REALBENCH .* total=(\d+) ok=(\d+)\/(\d+)/m.exec(text);
  if (!line || line[2] !== line[3]) throw new Error('realbench is not complete: ' + text.slice(-300));
  seen.realbench = +line[1];
  return seen;
}

for (let round = 1; round <= ROUNDS; round++)
  for (const [site, url] of SITES) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'first-'));
    const proxy = process.env.PROXY ? { proxy: { server: process.env.PROXY }, ignoreHTTPSErrors: true } : {};
    const open = async () => {
      const ctx = await playwright[BROWSER].launchPersistentContext(profile, proxy);
      await ctx.addInitScript(WATCH);
      return ctx;
    };
    let ctx;
    try {
      ctx = await open();
      let page = await ctx.newPage();
      for (const visit of VISITS) {
        if (visit === 'later') {
          await ctx.close();
          ctx = await open();
          page = await ctx.newPage();
        }
        const t0 = Date.now();
        if (visit === 'reload') await page.reload();
        else await page.goto(url).catch((e) => console.log('  goto: ' + String(e.message).slice(0, 80))); // WebKit: cut by the redirect;
        const m = await measure(page, t0);
        ((results[site] ||= {})[visit] ||= []).push(m);
        console.log(`${round} ${site} ${visit} ${JSON.stringify(m)}`);
      }
    } catch (e) {
      failed++;
      console.log(`FAIL ${round} ${site}: ${String((e && e.message) || e).slice(0, 500)}`);
    }
    if (ctx) await ctx.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  }

const mid = (a) => {
  const s = a.filter((x) => x !== undefined).sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : '-';
};
const out = [
  '=== SUMMARY ===',
  `FIRST-VISIT ${BROWSER}, ${ROUNDS} rounds, middle values in ms, smaller is better`,
  '| site | visit | ends at | isolated | redirect | service worker answers | prompt | programs ready | 40 x grep | realbench |',
  '|---|---|---|---|---|---|---|---|---|---|',
];
for (const [site] of SITES)
  for (const visit of VISITS) {
    const rows = results[site]?.[visit] || [];
    const of = (k) => mid(rows.map((r) => r[k]));
    const isolated = rows.map((r) => (r.isolatedNow ? 'yes' : 'no')).join(' ') || '-';
    const times = ['redirect', 'controlled', 'prompt', 'programs', 'loop', 'realbench'].map(of);
    out.push(`| ${[site, visit, rows[0]?.host, isolated, ...times].join(' | ')} |`);
  }
out.push(`RESULT ${failed ? 'FAIL ' + failed + ' of the profiles did not finish' : 'OK'}`);
const text = out.join('\n');
console.log(text);
fs.writeFileSync('first-visit-summary.txt', text + '\n');
process.exit(failed ? 1 : 0);
