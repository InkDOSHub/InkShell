// item TIDY, app.js: parts of the page that had no test (app.js and app/).
//   find     the find bar: opens, finds forward and back, says "not found", closes
//   fail     a start that fails: 1 core instead of more; again after 5 s and 10 s; then Settings opens
//   trace    a start that dies: the next one says how far it got, once, and starts with the safe defaults
//   cores    CORES-DEFAULT: the default cores (this device's, up to 4), a saved choice kept, a dead start with the default
//   room     roomtest: asks first, saves every step, reports the room, and a closed tab is reported by the next roomtest
//   put      a file from the device is in Linux: what the page says, and the paths that it types
//   folder   what Linux changes in a mounted folder reaches the folder: write, big write, ranges, move, delete, a folder that is
//            read-only; then Save changes of a folder that this browser cannot write to
//   memory   the memory test in Settings: its question, every step, the result
//   update   Settings > Update and About: the build of this page; the red dot and "new version" only when the server has a newer
//            one; Update now without a service worker ends on the new page, without the dot
// The engine is a stand-in (ENGINE below), so this tests the page alone: what the page does with each message of the engine.
// `page-unkernel` tests the page with the real one.
// usage: BROWSER=webkit|chromium node tests/app-parts.mjs   (repo root; PW = playwright package path, PORT)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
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
  const typed = (window.testTyped ||= []);
  window.testEmit = emit;
  return {
    stop() {},
    post(m) {
      posts.push(m.type);
      if (m.type === 'key') typed.push(m.data);
      if (window.testAnswer) window.testAnswer(m, emit);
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

const engine = WEBKIT ? browsers.webkit : browsers.chromium;
const browser = await engine.launch();
const profiles = [];

/** A context with a profile on disk: WebKit's private contexts have no folders of their own (OPFS). */
function onDisk(options) {
  profiles.push(fs.mkdtempSync(path.join(os.tmpdir(), 'app-parts-')));
  return engine.launchPersistentContext(profiles.at(-1), options);
}

/** A new visitor's page: `plan` = what each start does, `saved` = what this browser already keeps; `disk`: see onDisk. */
async function open(plan, saved = {}, disk = false, slow = false) {
  const options = { serviceWorkers: 'block' };
  const context = await (disk ? onDisk(options) : browser.newContext(options));
  const page = await context.newPage();
  page.on('pageerror', (e) => check(false, 'no error on the page', String(e)));
  await page.addInitScript((p) => {
    window.testPlan = p;
  }, plan);
  await page.goto(`http://localhost:${PORT}/empty.html`);
  await page.evaluate((s) => {
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v));
  }, saved);
  if (slow) await slowScripts(page);
  await page.goto(URL0);
  return page;
}

/** Each script comes 120 ms after the one before it, so the browser runs timers and answers between two of them. */
async function slowScripts(page) {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const names = [...html.matchAll(/<script src="(app(?:\/[\w-]+)?\.js)\?/g)].map((m) => m[1]);
  await page.route(/\/app(\/[\w-]+)?\.js\?/, async (route) => {
    const at = names.indexOf(new URL(route.request().url()).pathname.slice(1));
    await new Promise((resolve) => setTimeout(resolve, 120 * (at + 1)));
    await route.continue();
  });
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

    page = await open(['ok'], left, false, true); // slow scripts: the notes of the first files stay on the screen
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

  // CORES-DEFAULT: with no saved choice Linux gets this device's cores up to 4; a saved choice is kept; a start that died with
  // the default many cores makes only the next start use 1 core, and the second such death saves 1 core
  async cores() {
    let page = await open(['ok']);
    await shows(page, 'alpine:~#');
    const [hc, def] = await page.evaluate(() => [navigator.hardwareConcurrency, DEF_CPUS]);
    const want = Math.max(...[1, 2, 4].filter((n) => n <= Math.min(hc || 1, 8)));
    let [start] = await page.evaluate(() => testStarts);
    check(
      def === want && start.cpus === want && !(await stored(page, 'uk-machine'))?.cpus,
      'cores: the default is the cores of this device up to 4, nothing saved',
      [hc, def, start.cpus],
    );
    await close(page);

    page = await open(['ok'], { 'uk-machine': { cpus: 1 } });
    await shows(page, 'alpine:~#');
    [start] = await page.evaluate(() => testStarts);
    check(start.cpus === 1, 'cores: a saved 1 core is kept', start.cpus);
    await close(page);
    if (want < 2) return;

    // a start that the browser killed (no pagehide): its marks stay, and a new page with the same storage is that case
    const killed = async (saved) => {
      const p = await open(['hang'], saved);
      await shows(p, 'kernel line before the end');
      const left = {};
      for (const key of ['inkshell-boot', 'uk-machine']) {
        const v = await stored(p, key);
        if (v) left[key] = v;
      }
      await close(p);
      return left;
    };
    let left = await killed({});
    check((left['inkshell-boot'] || {}).cpus === want, 'cores: the start mark says how many cores it used', left);
    page = await open(['ok'], left);
    await shows(page, 'alpine:~#');
    [start] = await page.evaluate(() => testStarts);
    let machine = (await stored(page, 'uk-machine')) || {};
    check(
      start.cpus === 1 && machine.cpus === undefined && machine.cpusDied === 1,
      'cores: after one dead start with the default, 1 core this time only',
      [start.cpus, machine],
    );
    await page.reload();
    await shows(page, 'alpine:~#');
    [start] = await page.evaluate(() => testStarts);
    check(start.cpus === want, 'cores: the start after that has the default again', start.cpus);
    await close(page);

    left = await killed({ 'uk-machine': machine });
    page = await open(['ok'], left);
    await shows(page, 'alpine:~#');
    [start] = await page.evaluate(() => testStarts);
    machine = (await stored(page, 'uk-machine')) || {};
    check(start.cpus === 1 && machine.cpus === 1, 'cores: a second dead start with the default saves 1 core', [
      start.cpus,
      machine,
    ]);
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

  async put() {
    const page = await open(['ok']);
    await shows(page, 'alpine:~#');
    const put = (m) => page.evaluate((o) => testEmit({ type: 'put-done', ...o }), m);
    await put({ name: 'a.txt', path: '/root/a.txt', ok: true });
    check(await shows(page, '[a.txt saved as /root/a.txt]'), 'put: saved');
    await put({ name: 'b.txt', path: '/root/b.txt', ok: false });
    check(await shows(page, '[b.txt: could not be saved in Linux]'), 'put: could not be saved');
    await put({ name: 'c.zip', path: '/root/c.zip', ok: true, unpack: { to: '/root/c', kept: 0 } });
    check(await shows(page, '[c.zip unpacked as /root/c]'), 'put: unpacked');
    await put({ name: 'd.zip', path: '/root/d.zip', ok: true, unpack: { to: '/root/d', kept: 1 } });
    check(await shows(page, 'as /root/d (1 file already there kept as it was)]'), 'put: 1 file was already there');
    await put({ name: 'e.zip', path: '/root/e.zip', ok: true, unpack: { to: '/root/e', kept: 2 } });
    check(
      await shows(page, 'as /root/e (2 files already there kept as they were)]'),
      'put: 2 files were already there',
    );
    await put({ name: 'f.zip', path: '/root/f.zip', ok: true, unpack: { err: 'broken' } });
    check(await shows(page, 'saved as /root/f.zip (not unpacked: broken)]'), 'put: not unpacked');

    const files = (print) => page.evaluate((p) => (typeWait = { left: 3, paths: [], bad: [], print: p }), print);
    const three = async () => {
      await put({ name: 'x', path: '/root/x', ok: true });
      await put({ name: 'bad', path: '/root/bad', ok: false });
      await put({ name: "it's", path: "/root/it's", ok: true });
    };
    await files(false);
    await three();
    const typed = await page.evaluate(() => testTyped);
    check(typed.join('') === `'/root/x' '/root/it'\\''s'`, 'put: the paths are typed after the last file', typed);
    check(await shows(page, '[could not be saved in Linux: bad]'), 'put: names the file that failed');
    await files(true);
    await three();
    check(await shows(page, `[saved: '/root/x' '/root/it'\\''s']`), 'put: get prints the paths');
    check((await page.evaluate(() => testTyped.length)) === typed.length, 'put: and types nothing');
    check((await page.evaluate(() => window.__putDone)) === 12, 'put: every file is counted');
    await close(page);
  },

  async folder() {
    const page = await open(['ok'], {}, true);
    await shows(page, 'alpine:~#');
    const got = await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('test-folder', { create: true });
      if (!('createWritable' in FileSystemFileHandle.prototype)) return null;
      const big = new Uint8Array(5 * 1048576).map((_, i) => i % 251);
      // The engine's side: it gives pieces of the big file; mwrite (a worker writes) is not there, so it answers null.
      window.testAnswer = (m, emit) => {
        if (m.type === 'range') {
          const data = big.slice(m.off, m.off + m.len).buffer;
          setTimeout(() => emit({ type: 'range', id: m.id, size: big.length, data }), 0);
        }
        if (m.type === 'mwrite') setTimeout(() => emit({ type: 'range', id: m.id, n: 7 }), 0);
      };
      mounted.set('/mnt/t', { root: '/mnt/t', dir, files: new Map(), list: '', ro: false });
      const change = async (...ops) => {
        testEmit({ type: 'msync', root: '/mnt/t', ops: ops.map((o) => ({ ...o, path: '/mnt/t/' + o.path })) });
        await syncQ;
      };
      const names = async (d, at = '') => {
        const list = [];
        for await (const e of d.values())
          list.push(
            ...(e.kind === 'directory' ? [at + e.name + '/', ...(await names(e, at + e.name + '/'))] : [at + e.name]),
          );
        return list.sort();
      };
      const text = async (name) => (await (await dir.getFileHandle(name)).getFile()).text();
      const out = {};
      await change(
        { op: 'mkdir', path: 'sub' },
        { op: 'write', path: 'one.txt', data: 'one' },
        { op: 'write', path: 'sub/two.txt', data: 'two' },
        { op: 'unknown', path: 'x' },
      );
      out.written = [await names(dir), await text('one.txt')];
      await change({ op: 'wbig', path: 'big.bin', size: big.length });
      const back = new Uint8Array(await (await (await dir.getFileHandle('big.bin')).getFile()).arrayBuffer());
      out.big = back.length === big.length && back.every((b, i) => b === big[i]);
      out.count = mntStats.written;
      await change({ op: 'wpart', path: 'big.bin', size: big.length, ranges: [[0, 7]] });
      out.part = mntStats.written - out.count;
      window.inOpfsReal = inOpfs;
      inOpfs = async () => false; // as in a folder that the person picked: the page writes the ranges itself
      await change({ op: 'write', path: 'part.bin', data: new Uint8Array(20) });
      await change({
        op: 'wpart',
        path: 'part.bin',
        size: 12,
        ranges: [
          [2, 3],
          [8, 2],
        ],
      });
      out.ranges = [...new Uint8Array(await (await (await dir.getFileHandle('part.bin')).getFile()).arrayBuffer())];
      await change({ op: 'move', from: '/mnt/t/one.txt', path: 'sub/moved.txt' });
      await change(
        { op: 'remove', path: 'big.bin' },
        { op: 'remove', path: 'gone' },
        { op: 'remove', path: 'part.bin' },
      );
      out.after = await names(dir);
      out.known = [...mounted.get('/mnt/t').files.keys()].sort();
      mounted.get('/mnt/t').ro = true;
      await change({ op: 'write', path: 'no.txt', data: 'no' });
      out.readOnly = await names(dir);
      return out;
    });
    if (!got)
      console.log('INFO folder: this browser cannot write to a folder from the page; only Save changes is tested');
    else {
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const list = ['one.txt', 'sub/', 'sub/two.txt'];
      check(same(got.written, [list, 'one']), 'folder: new folder and files', got.written);
      check(got.big && got.count === 5 * 1048576, 'folder: a file of 5 MB arrives whole, in pieces', got.count);
      check(got.part === 7, 'folder: the worker writes the ranges of a file kept in the browser', got.part);
      check(
        same(got.ranges, [0, 0, 2, 3, 4, 0, 0, 0, 8, 9, 0, 0]),
        'folder: only the ranges change, and the size',
        got.ranges,
      );
      check(same(got.after, ['sub/', 'sub/moved.txt', 'sub/two.txt']), 'folder: move and delete', got.after);
      check(same(got.known, ['/mnt/t/sub/moved.txt', '/mnt/t/sub/two.txt']), 'folder: the list follows', got.known);
      check(same(got.readOnly, got.after), 'folder: nothing is written to a read-only one');
      check(await shows(page, '/mnt/t is read-only here'), 'folder: and the page says so');
    }

    await page.evaluate(() => {
      const change = (path, kind, size) => ({ path, kind, size, dir: false });
      const list = [change('/a.txt', 'new', 3), change('/b.txt', 'changed', 4), change('/c.txt', 'deleted', 0)];
      window.__uk = { overlays: { '/mnt/o': { changes: () => list, blobOf: async (p) => new Blob([p]) } } };
      Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
      saveChanges();
    });
    const listed = await page.textContent('#msave-list');
    check(
      /new +\/mnt\/o\/a\.txt {2}\(3 bytes\)\nchanged +\/mnt\/o\/b\.txt {2}\(4 bytes\)\ndeleted +\/mnt\/o\/c\.txt\n/.test(
        listed,
      ),
      'folder: Save changes lists them',
      listed,
    );
    const download = page.waitForEvent('download');
    await page.click('text=Download as .tar');
    const file = await download;
    const tar = fs.readFileSync(await file.path());
    const inTar = [tar.toString('latin1', 0, 7), tar.toString('latin1', 512, 518)];
    check(
      file.suggestedFilename() === 'mounted-changes.tar' && inTar.join() === 'o/a.txt,/a.txt',
      'folder: as a .tar',
      inTar,
    );
    await until(page, 'Downloaded', 3000, async () => (await page.textContent('#msave-msg')) !== '');
    const said = await page.textContent('#msave-msg');
    check(said === 'Downloaded mounted-changes.tar.', 'folder: and says what it did', said);
    await close(page);
  },

  async memory() {
    const page = await open(['ok']);
    await shows(page, 'alpine:~#');
    await page.goto(URL0 + '?selftest=small');
    await shows(page, 'alpine:~#');
    let question = '';
    page.on('dialog', (d) => {
      question = d.message();
      d.accept();
    });
    await page.evaluate(() => {
      const real = setTimeout;
      window.setTimeout = (f, ms, ...more) => real(f, ms === 20000 ? 0 : ms, ...more); // the 20 s of rest
      // The shell's side: an answer to every command that the test types.
      window.testAnswer = (m, emit) => {
        const mark = m.type === 'key' && /echo (STX\d+E)\$/.exec(m.data);
        if (!mark) return;
        const rc = m.data.includes('memtest 384M') ? 1 : 0;
        const text = `RC=${rc} RAM=300 SWAP=900 BYTES=3000000 WRC=0 DISKMB=11 ZRAMMB=22\r\n${mark[1]}2\r\n`;
        real(() => emit({ type: 'out', text }), 0);
      };
      selfTest(true);
    });
    await until(page, 'the result', 20000, async () => /survived/.test(await page.textContent('#st-out')));
    const result = await page.textContent('#st-out');
    check(
      question ===
        'Test memory on this device until it gives up: about 2 minutes. It types commands into the terminal (let any running ' +
          'program finish first), downloads 16 MB from the Alpine mirror through the relay, runs programs of 64 MB to 384 MB in ' +
          'Linux (zram and the swap disk), then asks for more and more memory until Safari says no. Safari will probably CLOSE ' +
          'THIS TAB near the end: that is the measurement. Linux saves your files first only at the normal steps, so Export what ' +
          'you need before. Open the page again and Settings shows the result. Continue?',
      'memory: the question',
      question,
    );
    const steps = result
      .split('\n')
      .slice(2)
      .map((line) => line.split(':')[0]);
    const all =
      'internet (minirootfs, ~3 MB)|memtest 64M|memtest 128M|memtest 256M|internet again (minirootfs, ~3 MB)|';
    check(steps.join('|') === all + 'memtest 384M|room probe|Tab survived every step.', 'memory: every step', steps);
    check(result.includes('Linux RAM 300 MB, swap 900 MB'), 'memory: what Linux has');
    check(/memtest 64M: [\d.]+ s, swap disk 11 MB, zram 22 MB, ok/.test(result), 'memory: a step that worked');
    check(/memtest 384M: .*FAILED \(rc 1\)/.test(result), 'memory: a step that failed');
    check(result.includes('room probe:  the page took 384 MB more'), 'memory: the room', result.slice(-160));
    const kept = await stored(page, 'inkshell-selftest-last');
    check(kept.steps.length === 7 && kept.running === false, 'memory: the result is kept');
    check((await stored(page, 'inkshell-selftest')) === null, 'memory: the mark of a running test is gone');
    check(await page.isEnabled('#selftest', { timeout: 1000 }), 'memory: the button works again');
    await close(page);
  },

  async update() {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const build = +/<script src="app\.js\?v=(\d+)/.exec(html)[1];
    const page = await open(['ok']);
    const says = async (id) => (await page.textContent(id)).trim();
    const dot = () => page.evaluate(() => document.getElementById('settings').classList.contains('has-upd'));
    const has = (text, number) => text.includes(`(build ${number})`);
    await shows(page, 'alpine:~#');
    check(has(await says('#upd-ver'), build), 'update: Settings shows the build of this page', await says('#upd-ver'));
    check(has(await says('#about-ver'), build), 'update: About shows it too', await says('#about-ver'));
    await page.evaluate(() => updDot());
    check(!(await dot()), 'update: no red dot when the server has the same build');
    await page.evaluate(() => updCheck());
    const same = await says('#upd-note');
    check(same.startsWith('You have the latest version'), 'update: Check says that it is the latest', same);

    // From here the server has the next build.
    const newer = html.replace(`app.js?v=${build}`, `app.js?v=${build + 1}`);
    await page.route(/\/index\.html/, (route) =>
      route.fulfill({
        body: newer,
        headers: {
          'content-type': 'text/html',
          'cross-origin-opener-policy': 'same-origin',
          'cross-origin-embedder-policy': 'require-corp',
        },
      }),
    );
    await page.evaluate(() => updCheck());
    const found = await says('#upd-note');
    check(
      found.startsWith('New version available') && has(found, build + 1),
      'update: Check finds the newer build',
      found,
    );
    await page.evaluate(() => {
      updLast = 0; // the next look would come 10 minutes later
      return updDot();
    });
    check(await dot(), 'update: a red dot when the server has a newer build');
    const again = page.waitForEvent('load', { timeout: 60000 });
    await page.evaluate(() => document.getElementById('upd-btn').click());
    await again;
    await shows(page, 'alpine:~#');
    check(has(await says('#upd-ver'), build + 1), 'update: after Update now, the new build', await says('#upd-ver'));
    await page.evaluate(() => updDot());
    check(!(await dot()), 'update: after Update now, no red dot');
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
for (const dir of profiles) fs.rmSync(dir, { recursive: true, force: true });
const good = checks.filter(Boolean).length;
const result = good === checks.length ? 'OK' : 'FAIL';
console.log(`=== SUMMARY ===\nRESULT ${result} app-parts: ${good}/${checks.length} (${wanted.join(', ')}) ${TAG}`);
process.exit(result === 'OK' ? 0 : 1);
