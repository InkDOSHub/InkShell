// item TIDY, app.js: parts of the page that had no test, checked before the file is split.
//   find     the find bar: opens, finds forward and back, says "not found", closes
//   fail     a start that fails: 1 core instead of more; again after 5 s and 10 s; then Settings opens
//   trace    a start that dies: the next one says how far it got, once, and starts with the safe defaults
//   room     roomtest: asks first, saves every step, reports the room, and a closed tab is reported by the next roomtest
// The engine is a stand-in (ENGINE below), so this tests the page alone: what the page does with each message of the engine.
// `page-unkernel` tests the page with the real one.
// usage: BROWSER=webkit|chromium node tests/app-parts.mjs   (repo root; PW = playwright package path, PORT)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const playwright = await import(process.env.PW || 'playwright');
const browsers = playwright.chromium ? playwright : playwright.default;
const WEBKIT = process.env.BROWSER === 'webkit';
const TAG = WEBKIT ? '[CI-WebKit]' : '[CI-Chromium]';
const PORT = +process.env.PORT || 8191;
const ROOT = process.cwd();
const URL0 = `http://localhost:${PORT}/index.html`;
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

// The stand-in for unkernel.js. The test sets window.testPlan: what start 1, 2, ... of the page does.
//   ok: shows a prompt;  fail: says it could not start;  hang: prints a line and never gets to the prompt
const ENGINE = `
export function boot({ emit }) {
  const starts = (window.testStarts ||= []);
  const posts = (window.testPosts ||= []);
  window.testEmit = emit;
  return {
    stop() {},
    post(m) {
      posts.push(m.type);
      if (m.type !== 'start') return;
      const plan = (window.testPlan || ['ok'])[starts.length] || 'ok';
      starts.push({ at: performance.now(), cpus: m.uk.cpus, mem: m.uk.mem });
      setTimeout(() => {
        if (plan === 'fail') emit({ type: 'done', boot: true, error: 'test: no kernel' });
        if (plan === 'hang') emit({ type: 'out', text: '\\r\\nkernel line before the end\\r\\n' });
        if (plan === 'ok') emit({ type: 'out', text: '\\r\\nalpine:~# ' });
      }, 50);
    },
  };
}`;

// The stand-in for probe-worker.js: it takes no memory. It reports 3 blocks of 128 MB; the end comes later, so that the
// test can close the page before it.
const PROBE = `
self.onmessage = async () => {
  for (const mb of [129, 257, 385]) { postMessage({ type: 'calib', mb }); await new Promise((r) => setTimeout(r, 400)); }
  setTimeout(() => postMessage({ type: 'calib', mb: 385, done: true }), 1500);
};`;

const STAND_INS = { '/empty.html': '<!doctype html>', '/unkernel.js': ENGINE, '/probe-worker.js': PROBE };

const server = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const headers = {
    'content-type': TYPES[path.extname(name)] || 'application/octet-stream',
    'cache-control': 'no-store',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
  };
  const file = path.join(ROOT, name);
  const body =
    STAND_INS[name] ||
    (file.startsWith(ROOT + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile() && fs.readFileSync(file));
  res.writeHead(body ? 200 : 404, headers);
  res.end(body || '');
});
await new Promise((resolve) => server.listen(PORT, resolve));

const checks = [];
const check = (pass, name, got = '') => {
  checks.push(!!pass);
  const more = got === '' ? '' : `: ${typeof got === 'string' ? got : JSON.stringify(got)}`;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${more.slice(0, 400)}`);
};

const screen = (page) =>
  page.evaluate(() => {
    const buffer = term.buffer.active;
    let text = '';
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i);
      text += (line.isWrapped ? '' : '\n') + line.translateToString(true);
    }
    return text;
  });
const until = async (page, what, ms, test) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return true;
    await page.waitForTimeout(100);
  }
  console.log(`INFO not seen in ${ms / 1000} s: ${what}; screen: ${(await screen(page)).slice(-600)}`);
  return false;
};
const shows = (page, text, ms = 10000) => until(page, text, ms, async () => (await screen(page)).includes(text));
const stored = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key);
const command = (page, value) =>
  page.evaluate((v) => testEmit({ type: 'out', text: `\x1b]1337;InkRoom=${btoa(v)}\x07` }), value);

const browser = await (WEBKIT ? browsers.webkit : browsers.chromium).launch();

/** A new visitor's page: `plan` = what each start does, `saved` = what this browser already keeps. */
async function open(plan, saved = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  page.on('pageerror', (e) => check(false, 'no error on the page', String(e)));
  await page.addInitScript((p) => {
    window.testPlan = p;
  }, plan);
  await page.goto(`http://localhost:${PORT}/empty.html`);
  await page.evaluate((s) => {
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v));
  }, saved);
  await page.goto(URL0);
  return page;
}
const close = (page) => page.context().close();

const parts = {
  async find() {
    const page = await open(['ok']);
    await shows(page, 'alpine:~#');
    await page.evaluate(() =>
      testEmit({ type: 'out', text: 'one pear\r\ntwo apple\r\nthree PEAR\r\nfour pear\r\nalpine:~# ' }),
    );
    await shows(page, 'four pear');
    check(await page.isHidden('#find'), 'find: hidden at the start');
    await page.evaluate(() => term.focus());
    await page.keyboard.press('Meta+f');
    check(await page.isVisible('#find'), 'find: Cmd+F opens it');
    const selected = () =>
      page.evaluate(() => {
        const at = term.getSelectionPosition();
        const line = at && term.buffer.active.getLine(at.start.y).translateToString(true);
        return [term.getSelection(), line];
      });
    await page.fill('#find-q', 'pear');
    await page.press('#find-q', 'Enter');
    const first = await selected();
    await page.press('#find-q', 'Enter');
    const second = await selected();
    check(
      /^pear$/i.test(first[0]) && /^pear$/i.test(second[0]) && first[1] !== second[1],
      'find: Enter goes to the next match, big or small letters',
      [first, second],
    );
    await page.press('#find-q', 'Shift+Enter');
    check((await selected())[1] === first[1], 'find: Shift+Enter goes back', await selected());
    await page.click('#find-next');
    const next = await selected();
    await page.click('#find-prev');
    check(next[1] === second[1] && (await selected())[1] === first[1], 'find: the two arrows do the same');
    await page.fill('#find-q', 'grape');
    await page.press('#find-q', 'Enter');
    check((await page.textContent('#find-n')) === 'not found', 'find: a word that is not there: "not found"');
    await page.fill('#find-q', 'grap');
    check((await page.textContent('#find-n')) === '', 'find: typing on clears "not found"');
    await page.press('#find-q', 'Escape');
    const focused = await page.evaluate(() => document.activeElement.className);
    check(
      (await page.isHidden('#find')) && /xterm/.test(focused),
      'find: Esc closes it, the terminal has the keyboard',
      focused,
    );
    await close(page);
  },

  async fail() {
    let page = await open(['fail', 'ok'], { 'uk-machine': { cpus: 4 } });
    const saidOneCore = await shows(page, 'did not start with 4 cores (test: no kernel): trying 1 core');
    await shows(page, 'alpine:~#');
    let starts = await page.evaluate(() => testStarts);
    check(
      saidOneCore && starts.length === 2 && starts[0].cpus === 4 && starts[1].cpus === 1,
      'fail: 4 cores did not start, so 1 core',
      starts.map((s) => s.cpus),
    );
    check((await stored(page, 'uk-machine')).cpus === 1, 'fail: 1 core is kept for the next time');
    await close(page);

    page = await open(['fail', 'fail', 'fail'], { 'uk-machine': { cpus: 1 } });
    check(await shows(page, 'trying again in 5 s'), 'fail: says that it tries again in 5 s');
    check(await shows(page, 'trying again in 10 s', 12000), 'fail: the second time in 10 s');
    check(await shows(page, 'Close other tabs', 15000), 'fail: the third time it says what to do');
    starts = await page.evaluate(() => testStarts);
    const waits = starts.slice(1).map((s, i) => Math.round(s.at - starts[i].at));
    check(
      starts.length === 3 && waits[0] >= 4900 && waits[0] < 8000 && waits[1] >= 9900 && waits[1] < 13000,
      'fail: 3 starts, the waits are real (ms)',
      waits,
    );
    check(await until(page, 'Settings', 5000, () => page.isVisible('#panel')), 'fail: Settings opens');
    check(await page.isVisible('#start'), 'fail: Settings shows Start');
    await page.evaluate(() => {
      testPlan[3] = 'ok';
    });
    await page.click('#start');
    check(await shows(page, 'alpine:~#'), 'fail: Start works again after that');
    await close(page);
  },

  async trace() {
    let page = await open(['hang'], { 'uk-machine': { cpus: 2, mem: 1024, memUser: true } });
    await shows(page, 'kernel line before the end');
    const seen = await until(page, 'the saved trace', 5000, async () =>
      ((await stored(page, 'inkshell-trace')) || { tail: '' }).tail.includes('kernel line'),
    );
    const trace = await stored(page, 'inkshell-trace');
    check(
      seen && trace.booted === false && trace.t > 0,
      'trace: saved while Linux starts, with the last lines',
      trace && trace.tail,
    );
    check(!!(await stored(page, 'inkshell-boot')), 'trace: this start is marked as not finished');

    // A tab that the browser kills gets no 'pagehide', so its marks stay. A new page with the same storage is that case.
    const left = {};
    for (const key of ['inkshell-trace', 'inkshell-boot', 'uk-machine']) left[key] = await stored(page, key);
    await page.addInitScript(() => {
      window.testPlan = ['ok'];
    });
    await page.reload(); // a page that the person reloads is no failed start
    await shows(page, 'alpine:~#');
    const own = await page.evaluate(() => testStarts[0]);
    check(
      !/BOOT-TRACE|safe defaults/.test(await screen(page)) && own.cpus === 2 && own.mem === 1024,
      'trace: a reload during the start changes nothing',
      own,
    );
    await close(page);

    page = await open(['ok'], left);
    await shows(page, 'alpine:~#');
    const text = await screen(page);
    check(
      /BOOT-TRACE: the last start was last seen [\d.]+ s in, before the prompt/.test(text),
      'trace: the next start says how far it got',
    );
    check(/last screen: .*kernel line before the end/.test(text), 'trace: and what was on the screen');
    check(
      /the last start did not reach the prompt: starting with the safe defaults/.test(text),
      'trace: and that it uses the safe defaults',
    );
    const [start] = await page.evaluate(() => testStarts);
    const machine = await stored(page, 'uk-machine');
    check(
      start.cpus === 1 && start.mem < 1024 && machine.mem === undefined,
      'trace: 1 core, less memory, the old choice is dropped',
      [start, machine],
    );
    await until(page, 'the trace is deleted', 3000, async () => !(await stored(page, 'inkshell-trace')));
    await page.waitForTimeout(600); // the page saves a trace every 250 ms: none may come after the prompt
    check(
      !(await stored(page, 'inkshell-trace')) && !(await stored(page, 'inkshell-boot')),
      'trace: a good start keeps neither',
    );

    await page.reload();
    await shows(page, 'alpine:~#');
    check(!/BOOT-TRACE|safe defaults/.test(await screen(page)), 'trace: the start after that says nothing');
    await close(page);
  },

  async room() {
    const page = await open(['ok']);
    await shows(page, 'alpine:~#');
    await command(page, 'run');
    check(
      (await page.isVisible('#ask')) && !(await stored(page, 'inkshell-roomtest')),
      'room: asks first, nothing runs yet',
      await page.textContent('#ask'),
    );
    await page.click('#ask button:not(.x)');
    const step = await until(
      page,
      'a saved step',
      5000,
      async () => ((await stored(page, 'inkshell-roomtest')) || {}).mb >= 128,
    );
    const running = await stored(page, 'inkshell-roomtest');
    check(step && running.running === true, 'room: every step is saved while it runs', running);
    check(
      await shows(page, 'the page took 384 MB more, then the browser refused more'),
      'room: says how much room there was',
    );
    const after = await stored(page, 'inkshell-roomtest');
    check(after.running === false && after.mb === 384, 'room: the result is kept', after);

    await command(page, 'trim');
    await page.click('#ask button:not(.x)');
    check(await shows(page, 'let go of the spare program Workers'), 'room: --trim says what it does');
    check(await page.evaluate(() => testPosts.includes('trim')), 'room: --trim asks the engine to let go');
    await until(page, 'the third block', 9000, async () => {
      const now = await stored(page, 'inkshell-roomtest');
      return now.running && now.mb === 384;
    });
    await page.reload(); // as when the browser closes the tab in the middle
    await shows(page, 'alpine:~#');
    await command(page, 'run');
    check(
      await shows(page, 'the last run closed the tab after the page had taken 384 MB more'),
      'room: the next roomtest reports a closed tab',
    );
    check((await stored(page, 'inkshell-roomtest')).running === false, 'room: and reports it once');

    await command(page, 'report');
    check(await shows(page, 'no automatic results yet'), 'room: --report without results says so');
    await command(page, 'auto:with python');
    check(await shows(page, 'automatic run "with python": taking memory in 10 s'), 'room: --auto needs no tap');
    const loaded = page.waitForEvent('load', { timeout: 30000 }).then(
      () => true,
      () => false,
    );
    check(await loaded, 'room: --auto reloads the page after a step');
    await shows(page, 'alpine:~#');
    await command(page, 'report');
    check(
      await shows(page, 'with python'),
      'room: --report shows the step',
      (await stored(page, 'inkshell-roomauto')).map((r) => [r.label, r.mb, r.why]),
    );
    await command(page, 'auto-reset');
    check((await stored(page, 'inkshell-roomauto')).length === 0, 'room: a new --auto starts with an empty list');
    await close(page);
  },
};

const wanted = process.env.PARTS ? process.env.PARTS.split(',') : Object.keys(parts);
for (const name of wanted) {
  try {
    await parts[name]();
  } catch (e) {
    check(false, `${name}: ran to its end`, String((e && e.stack) || e));
  }
}
await browser.close();
server.close();
const good = checks.filter(Boolean).length;
const result = good === checks.length ? 'OK' : 'FAIL';
console.log(`=== SUMMARY ===\nRESULT ${result} app-parts: ${good}/${checks.length} (${wanted.join(', ')}) ${TAG}`);
process.exit(result === 'OK' ? 0 : 1);
