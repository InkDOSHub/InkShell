// item TIDY: parts of the start of unkernel.js that no other test names, tested before the code moves to files of its own.
//   gfx    ?vk=1&wl=1 is remembered in this browser, ?vk=0&wl=0 forgets it
//   shader a WebGPU shader error reaches the terminal and a guest file; clip_distances is taken out where the browser needs it
//   store  the Store's list, install and remove; names outside the catalog are refused
//   tabs   a second tab says that it does not save, and does not
//   fail   a start that fails (?ukfail=1) or takes too long (?uktimeout=) says so and lets the disk go
//   fresh  every start is a fresh Linux: an old saved session is deleted, none is saved, /data files stay (SESSION-OFF)
// usage: BROWSER=chromium|webkit node tests/start-parts.mjs   (CASES=gfx,store: only these)
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const PORT = +process.env.PORT || 8161;
const BOOT_MS = 240000;
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};
const root = process.cwd();

function serveFile(req, res) {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  const size = fs.statSync(p).size;
  const head = {
    'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m) {
    res.writeHead(200, { ...head, 'content-length': size });
    fs.createReadStream(p).pipe(res);
    return;
  }
  const a = m[1] ? +m[1] : size - +m[2];
  const b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  res.writeHead(206, { ...head, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
  fs.createReadStream(p, { start: a, end: b }).pipe(res);
}
const server = http.createServer(serveFile).listen(PORT);

const checks = [];
function check(ok, what) {
  checks.push({ ok: !!ok, what });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
}

// one browser profile per case, so nothing remembered goes from one case to the next
async function withBrowser(work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-parts-'));
  const browser = WK ? pw.webkit : pw.chromium;
  const ctx = await browser.launchPersistentContext(dir, { viewport: { width: 1200, height: 900 } });
  try {
    await work(ctx);
  } finally {
    await ctx.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function newPage(ctx) {
  const p = await ctx.newPage();
  p.on('dialog', (d) => d.accept().catch(() => {}));
  return p;
}

// `messages` in the page: what unkernel.js sends to app.js, terminal output left out
async function open(p, query) {
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0&swap=0${query}`);
  await p.evaluate(() => {
    if (!w) $('start').click();
    const toPage = w.onmessage;
    self.messages = [];
    w.onmessage = (ev) => {
      if (ev.data.type !== 'out') self.messages.push(ev.data);
      return toPage(ev);
    };
  });
}

const booted = (p) =>
  p.waitForFunction(() => !!w && bootTail === null && window.__uk?.vm && window.__uk.wasi !== 'starting', null, {
    timeout: BOOT_MS,
    polling: 300,
  });

// the terminal's text with wrapped rows joined
const screen = (p) =>
  p.evaluate(() => {
    const b = term.buffer.active;
    let s = '';
    for (let i = 0; i < b.length; i++) {
      const line = b.getLine(i);
      if (line) s += (line.isWrapped ? '' : '\n') + line.translateToString(true);
    }
    return s;
  });

async function waitForText(p, re, ms) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const m = re.exec(await screen(p).catch(() => ''));
    if (m) return m[0];
    await p.waitForTimeout(200);
  }
  return '';
}

// a command in the guest, as root, beside the terminal
const guest = (p, cmd) =>
  p.evaluate(async (c) => {
    const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 60000 });
    return r.stdout.trim();
  }, cmd);

async function gfx(ctx) {
  const p = await newPage(ctx);
  const KEPT = /\[graphics on: ([^(]*) \(remembered/;
  const visit = async (query) => {
    await open(p, `&data=0${query}`);
    await booted(p);
    const line = KEPT.exec(await screen(p));
    const dev = await guest(p, 'grep -o kw.wayland=1 /proc/cmdline');
    return p.evaluate(
      ([line, dev]) => ({ line, wayland: dev !== '', vk: window.__uk.vk, saved: localStorage.getItem('inkshell-gfx') }),
      [line ? line[1] : '', dev],
    );
  };
  const show = (r) => JSON.stringify(r);
  let r = await visit('&vk=1&wl=1');
  check(r.vk && r.wayland && !r.line && r.saved, `gfx: ?vk=1&wl=1 turns both on and is remembered (${show(r)})`);
  r = await visit('');
  check(r.vk && r.wayland && r.line === 'Vulkan + windows', `gfx: the next visit has both and says so (${show(r)})`);
  // VK-DEFAULT: an address without ?vk leaves Vulkan on by default (not remembered, not in the line); ?vk=0 is remembered as off
  r = await visit('&wl=1');
  check(r.vk && r.wayland && !r.line, `gfx: ?wl=1 alone replaces the choice, Vulkan on by default (${show(r)})`);
  r = await visit('');
  check(
    r.vk && r.wayland && r.line === 'windows',
    `gfx: the next visit has windows remembered, Vulkan by default (${show(r)})`,
  );
  r = await visit('&vk=0&wl=0');
  check(
    !r.vk && !r.wayland && r.saved === '{"wl":false,"vk":false}',
    `gfx: ?vk=0&wl=0 turns both off, Vulkan's off is kept (${show(r)})`,
  );
  r = await visit('');
  check(!r.vk && !r.wayland && !r.line, `gfx: the next visit has none (${show(r)})`);
  r = await visit('&vk=1');
  check(r.vk && !r.wayland && r.saved === '{"wl":false,"vk":true}', `gfx: ?vk=1 turns it on again (${show(r)})`);

  // SET-WINDOWS: Settings > Graphics > Windows does the same with a plain address (the Home Screen app has no ?vk=1&wl=1)
  const box = () => p.evaluate(() => ({ on: $('wl-on').checked, off: $('wl-on').disabled }));
  const tick = async () => {
    await p.evaluate(() => $('settings').click());
    await p.click('#wl-on');
    await p.evaluate(() => (window.__oldVm = window.__uk.vm));
    await p.click('#apply');
    await p.waitForFunction(() => window.__uk?.vm && window.__uk.vm !== window.__oldVm, null, {
      timeout: BOOT_MS,
      polling: 300,
    });
    await booted(p);
    const dev = await guest(p, 'grep -o kw.wayland=1 /proc/cmdline');
    return {
      wayland: dev !== '',
      vk: await p.evaluate(() => window.__uk.vk),
      search: await p.evaluate(() => location.search),
    };
  };
  await p.evaluate(() => localStorage.removeItem('inkshell-gfx'));
  r = await visit('');
  check(r.vk && !r.wayland, `set-windows: nothing chosen, no windows (${show(r)})`);
  r = await tick();
  check(
    r.vk && r.wayland && !/wl=/.test(r.search),
    `set-windows: ticked + Restart, windows on, same address (${show(r)})`,
  );
  r = await visit('');
  check(r.wayland && r.line === 'Vulkan + windows', `set-windows: kept at the next visit (${show(r)})`);
  r = await tick();
  check(r.vk && !r.wayland, `set-windows: unticked + Restart, windows off (${show(r)})`);
  await visit('&vk=1&wl=1');
  await p.evaluate(() => $('settings').click());
  r = await box();
  check(r.on && r.off, `set-windows: with ?vk=1&wl=1 the address decides, the box is on and locked (${show(r)})`);
  await p.click('#fechar');
}

// a stand-in for WebGPU that keeps the shader it was given and fails to build a pipeline, as WebKit's Metal compiler does
function fakeWebGpu() {
  self.shaders = [];
  self.GPUDevice = class {
    createShaderModule(d) {
      self.shaders.push(d.code);
      return {};
    }
    createRenderPipeline() {}
    createComputePipeline() {}
    createRenderPipelineAsync() {
      const text = `Failed to compile the shader source, generated metal:\n${'// metal\n'.repeat(60)}`;
      return Promise.reject(new Error(`${text}program_source:7:3: error: no viable conversion`));
    }
    popErrorScope() {
      return Promise.resolve(null);
    }
  };
}

const CLIP_SHADER = `enable clip_distances;
struct Inner {
  @builtin(clip_distances) planes: array<f32, 5>,
}
struct Out {
  @builtin(position) pos: vec4<f32>,
  @builtin(clip_distances) planes: array<f32, 5>,
  @location(0) color: vec4<f32>,
}
@vertex fn main() -> Out {
  var i: Inner;
  return Out(vec4<f32>(0.0, 0.0, 0.0, 1.0), i.planes, vec4<f32>(1.0, 0.5, 0.0, 1.0));
}`;

const buildPipeline = (p) =>
  p.evaluate(async (code) => {
    const device = new GPUDevice();
    const module = device.createShaderModule({ code });
    const failed = await device
      .createRenderPipelineAsync({ vertex: { module, entryPoint: 'main' } })
      .catch((e) => e.message);
    return { failed: String(failed), code: self.shaders.at(-1) };
  }, CLIP_SHADER);

async function shader(ctx) {
  const p = await newPage(ctx);
  await p.addInitScript(fakeWebGpu);
  await open(p, '&data=0&vk=1&vkclip=strip');
  await booted(p);
  const { failed, code } = await buildPipeline(p);
  const flat = code.replace(/\s+/g, ' ');
  check(!/clip_distances/.test(code), 'shader: ?vkclip=strip leaves no clip_distances');
  check(
    /struct Out \{ @builtin\(position\) pos: vec4<f32>, @location\(0\) color: vec4<f32>, \}/.test(flat) &&
      /return Out\(vec4<f32>\(0.0, 0.0, 0.0, 1.0\), vec4<f32>\(1.0, 0.5, 0.0, 1.0\)\);/.test(flat) &&
      /struct Inner \{ planes: array<f32, 5>, \}/.test(flat),
    `shader: the output loses that member and its value, the inner struct keeps its array (${flat.slice(0, 90)}...)`,
  );
  check(/no viable conversion/.test(failed), 'shader: the program still gets the error');
  const line = await waitForText(p, /program_source:7:3: error: no viable conversion/, 5000);
  check(line, 'shader: the error line is in the terminal');
  const file = await guest(p, 'sleep 1; cat /tmp/kwvk-error.txt');
  check(
    /generated metal/.test(file) &&
      /no viable conversion/.test(file) &&
      /WGSL vertex \(entry main\)/.test(file) &&
      /fn main\(\)/.test(file),
    `shader: /tmp/kwvk-error.txt has the whole message and the shader (${file.length} bytes)`,
  );
  await buildPipeline(p);
  await p.waitForTimeout(500);
  const said = (await screen(p)).split('clip planes wrong').length - 1;
  check(said === 1, `shader: the note about clip planes is printed once (${said})`);
  await open(p, '&data=0&vk=1&vkclip=keep');
  await booted(p);
  check((await buildPipeline(p)).code === CLIP_SHADER, 'shader: ?vkclip=keep leaves the shader as it is');
}

const lastStore = (p) => p.evaluate(() => self.messages.findLast((m) => m.type === 'store' && m.items) || null);
const askStore = (p, msg) => p.evaluate((m) => w.postMessage(m), msg);

async function storeJob(p, op, name) {
  await askStore(p, { type: 'store-do', op, name });
  await p.waitForFunction(
    ([op, name]) =>
      self.messages.some((m) => m.type === 'store' && !m.job && m.done?.op === op && m.done.name === name),
    [op, name],
    { timeout: 120000, polling: 200 },
  );
  return lastStore(p);
}

async function store(ctx) {
  const p = await newPage(ctx);
  const NAME = 'banner';
  await open(p, '&data=0');
  await askStore(p, { type: 'store' });
  const early = await p.waitForFunction(() => self.messages.find((m) => m.type === 'store'), null, {
    timeout: BOOT_MS,
    polling: 50,
  });
  check((await early.jsonValue()).items === null, 'store: before Linux is ready the list is "not yet" (null)');
  await booted(p);
  await askStore(p, { type: 'store' });
  await p.waitForFunction(() => self.messages.some((m) => m.type === 'store' && m.items), null, { timeout: 30000 });
  const list = await lastStore(p);
  const entry = (s) => s.items.find((x) => x.name === NAME);
  const names = new Set(list.items.map((x) => x.name));
  check(
    list.items.length > 50 && names.size === list.items.length,
    `store: ${list.items.length} programs, no name twice`,
  );
  check(
    entry(list) && !entry(list).installed && entry(list).size > 0 && entry(list).license,
    `store: ${JSON.stringify(entry(list))}`,
  );
  for (const [op, name] of [
    ['add', 'no-such-program'],
    ['add', '-x; touch /tmp/bad'],
    ['del', NAME],
    ['fix', NAME],
  ])
    await askStore(p, { type: 'store-do', op, name });
  await p.waitForTimeout(3000);
  const jobs = await p.evaluate(() => self.messages.filter((m) => m.type === 'store' && (m.job || m.done)).length);
  check(
    jobs === 0,
    `store: a name outside the catalog, a removal of what is not there and another verb start nothing (${jobs})`,
  );
  let s = await storeJob(p, 'add', NAME);
  check(
    s.done.rc === 0 && entry(s).installed && s.log.trim(),
    `store: installed, with apk's output (${s.log.trim().split('\n').at(-1)})`,
  );
  const shown = await p.evaluate((n) => self.messages.some((m) => m.job?.op === 'add' && m.busy.includes(n)), NAME);
  check(shown, 'store: the page was told while it was installing');
  const ran = await guest(p, `. /etc/profile; ${NAME} hi | wc -l`);
  check(+ran > 3, `store: the program runs (${ran} lines)`);
  s = await storeJob(p, 'del', NAME);
  check(s.done.rc === 0 && !entry(s).installed, 'store: removed');
}

async function tabs(ctx) {
  const WARN = /already open in another tab[^\]]*NOT saved/;
  const first = await newPage(ctx);
  await open(first, '');
  await booted(first);
  await guest(first, 'echo one > /root/first; sync');
  await first.waitForTimeout(1500);
  check(!WARN.test(await screen(first)), 'tabs: the first tab gets no warning');
  // SEC-PERSIST2: the Disk indicator keeps a mark while /data is in memory (app/notices.js diskMark, every 2 s)
  const MARK = () => {
    const b = document.querySelector('#ukbar [data-k=disk]');
    return !!b && b.classList.contains('disk-mem');
  };
  const marked = (p) =>
    p
      .waitForFunction(MARK, null, { timeout: 8000 })
      .then(() => true)
      .catch(() => false);
  check(!(await first.evaluate(MARK)), 'tabs: the first tab has no "not saved" mark on Disk');
  const second = await newPage(ctx);
  await open(second, '');
  await booted(second);
  check(WARN.test(await screen(second)), 'tabs: the second tab says that its changes are not saved');
  check(await marked(second), 'tabs: the second tab keeps a "not saved" mark on Disk');
  // WebKit keeps the disk in OPFS, which has no in-memory copy mode (openDisks in uk-disk.js): the second tab starts empty
  const seen = await guest(second, 'cat /root/first 2>/dev/null || echo none');
  if (WK) check(seen === 'none', `tabs: the second tab starts with a fresh disk (${seen})`);
  else check(seen === 'one', `tabs: the second tab has a copy of the files (${seen})`);
  await guest(second, 'echo two > /root/second; sync');
  await second.waitForTimeout(1500);
  await second.close();
  await guest(first, 'sync');
  await open(first, '');
  await booted(first);
  const kept = await guest(first, 'cat /root/first; ls /root/second 2>&1 | grep -c "No such"');
  check(
    kept.replace(/\s+/g, ' ') === 'one 1',
    `tabs: afterwards the disk has the first tab's file only (${JSON.stringify(kept)})`,
  );
}

async function failedStart(p, query, reason) {
  await open(p, query);
  await p.waitForFunction(() => self.messages.some((m) => m.type === 'done' && m.boot), null, {
    timeout: BOOT_MS,
    polling: 100,
  });
  const { error, held } = await p.evaluate(async () => {
    const done = self.messages.find((m) => m.type === 'done');
    await new Promise((r) => setTimeout(r, 300));
    return { error: done.error, held: (await navigator.locks.query()).held.map((l) => l.name) };
  });
  check(reason.test(error), `fail: ${query} is reported (${error})`);
  return held;
}

async function fail(ctx) {
  const p = await newPage(ctx);
  await open(p, '');
  await booted(p);
  await guest(p, 'echo kept > /root/file; sync');
  const own = await p.evaluate(async () => (await navigator.locks.query()).held.map((l) => l.name));
  await p.waitForTimeout(1500);
  const held = await failedStart(p, '&ukfail=1', /^unkernel: boot failure forced/);
  const disk = own.filter((n) => /data|disk/i.test(n));
  check(
    disk.length && !disk.some((n) => held.includes(n)),
    `fail: the disk's lock is let go (${disk.join()}; still held: ${held.join() || 'none'})`,
  );
  await failedStart(p, '&ukfail=1&ukworker=1', /^unkernel: boot failure forced/);
  await open(p, '');
  await booted(p);
  check((await guest(p, 'cat /root/file')) === 'kept', 'fail: the next start works, with the files');
  // a quick machine starts within a second, the smallest limit there is: this one timer (nobody else waits 1234 ms) ends at once
  await p.addInitScript(() => {
    const real = self.setTimeout;
    self.setTimeout = (f, ms, ...rest) => real(f, ms === 1234 ? 1 : ms, ...rest);
  });
  await failedStart(p, '&data=0&uktimeout=1234&ukfail=0', /^unkernel: no boot within 1234 ms/);
}

// SESSION-OFF: what an older version left in OPFS (TERM-SNAP: inkshell-snap/ with snap.bin and snap.json)
async function plantOldSession() {
  const top = await navigator.storage.getDirectory();
  const dir = await top.getDirectoryHandle('inkshell-snap', { create: true });
  for (const n of ['snap.bin', 'snap.json']) await dir.getFileHandle(n, { create: true });
  return [...(await Array.fromAsync(top.keys()))].includes('inkshell-snap');
}
const hasOldSession = (p) =>
  p.evaluate(async () =>
    (await Array.fromAsync((await navigator.storage.getDirectory()).keys())).includes('inkshell-snap'),
  );

async function fresh(ctx) {
  const p = await newPage(ctx);
  await p.goto(`http://localhost:${PORT}/no-page.html`); // same origin, no page: nothing starts yet
  check(await p.evaluate(plantOldSession), 'fresh: an old saved session is in this browser first');
  await open(p, '');
  await booted(p);
  const asked = await p.evaluate(() => self.messages.filter((m) => /snap|restor/.test(m.type)).map((m) => m.type));
  const said = /Saved session|Continued the session|saved session/i.test(await screen(p));
  check(!asked.length && !said, `fresh: nothing is offered (${asked.join() || 'no message'}, text: ${said})`);
  const dropped = await p.evaluate(() => window.__uk.oldSessionDropped);
  check(
    dropped === true && !(await hasOldSession(p)),
    `fresh: the old saved session is deleted at the start (${dropped})`,
  );
  await guest(p, 'echo kept > /root/file; echo gone > /tmp/file; sync');
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await p.waitForTimeout(5000);
  check(!(await hasOldSession(p)), 'fresh: leaving the screen saves no session');
  await open(p, '');
  await booted(p);
  const files = (await guest(p, 'cat /root/file; ls /tmp/file 2>&1 | grep -c "No such"')).replace(/\s+/g, ' ');
  const again = await p.evaluate(() => window.__uk.oldSessionDropped);
  check(
    files === 'kept 1' && again === undefined,
    `fresh: a reload is a fresh Linux with the files kept (${files}; ${again})`,
  );
}

const ALL = { gfx, shader, store, tabs, fail, fresh };
const names = (process.env.CASES || Object.keys(ALL).join(',')).split(',');
for (const name of names) {
  const t = Date.now();
  const before = checks.length;
  await withBrowser(ALL[name]).catch((e) => check(false, `${name}: stopped: ${String(e?.message || e).slice(0, 300)}`));
  console.log(`--- ${name}: ${checks.length - before} checks, ${Math.round((Date.now() - t) / 1000)} s`);
}
const good = checks.filter((c) => c.ok).length;
const pass = good === checks.length;
const summary = [
  '=== SUMMARY ===',
  `${TAG} START-PARTS: ${names.join(', ')}`,
  ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.what}`),
  `RESULT ${pass ? 'OK' : 'FAIL'} ${good}/${checks.length}`,
].join('\n');
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
server.close();
process.exit(pass ? 0 : 1);
