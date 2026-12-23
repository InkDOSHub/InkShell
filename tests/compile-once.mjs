// COMPILE-ONCE (ROADMAP plan 3d): what a person pays for compiling the catalog's WebAssembly programs, and when it is paid
// again. It only measures: it is red when a part is incomplete, never because of a slow number. Two parts, in turns:
//   page    the real page, isolated as the real site: the first and the second start of each program, in a new browser, after a
//           reload and after the browser was closed and opened again. The time of a start is split: fetch, checksum, compile.
//   engine  an empty page with the same modules: does the browser keep compiled code (same page, reload, new process), what
//           streaming saves, what a Worker pays for a module it is sent, if IndexedDB takes a module, memory, and in WebKit
//           what the compile costs with other settings of JavaScriptCore (is its first tier already the lazy one?).
// usage: BROWSER=webkit|chromium CLANG_WASM=llvm.core.wasm [ROUNDS=5] [PARTS=page,engine] node tests/compile-once.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const playwright = await import(process.env.PW || 'playwright');
const KIND = process.env.BROWSER === 'chromium' ? 'chromium' : 'webkit';
const type = (playwright[KIND] ? playwright : playwright.default)[KIND];
const ROUNDS = +(process.env.ROUNDS || 5);
const PARTS = (process.env.PARTS || 'page,engine').split(',');
const PORT = +(process.env.PORT || 8163);
const SITE = `http://localhost:${PORT}`;
const root = process.cwd();
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const ISOLATED = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'cross-origin',
};
const problems = [];
const notes = new Map();

// ---------------------------------------------------------------- the site
const mirror = new Map(
  fs
    .readFileSync(path.join(root, 'catalog/mirror.txt'), 'utf8')
    .split('\n')
    .map((l) => l.split('\t'))
    .filter((c) => /^[0-9a-f]{64}$/.test(c[0]))
    .map((c) => [c[2].replace(/\.wasm.*/, ''), path.join(root, 'catalog', c[2].replace(/\?.*/, ''))]),
);
if (process.env.CLANG_WASM) mirror.set('clang', process.env.CLANG_WASM);
const WORKER = `onmessage = (e) => { const t = performance.now(); const imports = {};
  for (const i of WebAssembly.Module.imports(e.data)) (imports[i.module] ||= {})[i.name] = i.kind === 'function' ? () => 0
    : i.kind === 'memory' ? new WebAssembly.Memory({ initial: 1024, maximum: 65536, shared: true }) : 0;
  let error = ''; try { new WebAssembly.Instance(e.data, imports); } catch (x) { error = String(x); }
  postMessage({ ms: performance.now() - t, error }); };`;
http
  .createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, SITE).pathname);
    const own = {
      '/_empty.html': ['text/html', '<!doctype html><title>x</title>'],
      '/_worker.js': ['text/javascript', WORKER],
    }[name];
    if (own) return void res.writeHead(200, { ...ISOLATED, 'content-type': own[0] }).end(own[1]);
    const module = /^\/_mod\/(.+)\.wasm$/.exec(name);
    const file = module ? mirror.get(module[1]) : path.join(root, name);
    if (!file || (!module && !file.startsWith(root)) || !fs.existsSync(file) || !fs.statSync(file).isFile())
      return void res.writeHead(404).end();
    const size = fs.statSync(file).size;
    const head = {
      ...ISOLATED,
      'content-type': file.endsWith('.wasm')
        ? 'application/wasm'
        : TYPES[path.extname(file)] || 'application/octet-stream',
      'accept-ranges': 'bytes',
      'cache-control': 'max-age=86400', // the browser may keep the file, and what it compiled from it
      etag: `"${size}"`,
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!range) {
      res.writeHead(200, { ...head, 'content-length': size });
      return void fs.createReadStream(file).pipe(res);
    }
    const start = range[1] ? +range[1] : size - +range[2];
    const end = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
    res.writeHead(206, {
      ...head,
      'content-range': `bytes ${start}-${end}/${size}`,
      'content-length': end - start + 1,
    });
    fs.createReadStream(file, { start, end }).pipe(res);
  })
  .listen(PORT);

// ---------------------------------------------------------------- numbers
const samples = new Map(); // "a|b|c" -> [numbers]
const add = (key, value) => (samples.get(key) || samples.set(key, []).get(key)).push(value);
function median(key) {
  const v = (samples.get(key) || []).filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : NaN;
}
const show = (key) => {
  const m = median(key);
  return Number.isFinite(m) ? (m < 10 ? m.toFixed(1) : Math.round(m).toLocaleString('en')) : '-';
};
const table = (head, rows) => [
  `| ${head.join(' | ')} |`,
  `|${head.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${r.join(' | ')} |`),
];

const profileDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'compile-once-'));
const open = async (profile, env) => {
  const context = await type.launchPersistentContext(profile, {
    viewport: { width: 1100, height: 800 },
    env: { ...process.env, ...env },
  });
  return { context, page: context.pages()[0] || (await context.newPage()) };
};
const diskMB = (dir) => +execFileSync('du', ['-sk', dir], { encoding: 'utf8' }).split('\t')[0] / 1024;

// ---------------------------------------------------------------- part 1: the real page
const PROGRAMS = [
  // [name, catalog package, command that does nearly nothing, name of the module's file]
  ['clang', 'clang', 'clang --version', ''],
  ['clang, 1 file', '', 'cd /tmp && echo "int f(int a){return a+1;}" > c1.c && clang -c -O1 c1.c -o c1.o', ''],
  ['python3', 'python3', 'python3 -c pass'],
  ['git', 'git', 'git --version'],
  ['sort (coreutils)', 'sort', 'echo a | sort'],
  ['sqlite3', 'sqlite', 'sqlite3 :memory: "select 1"'],
  ['grep', 'grep', 'echo a | grep a'],
  ['awk (catalog)', 'onetrue-awk', 'echo a | awk "{print}"'],
  ['sed (catalog)', 'sed', 'echo a | sed s/a/b/'],
  ['diff (catalog)', 'diffutils', 'diff /etc/passwd /etc/passwd'],
  ['gzip', 'gzip', 'echo a | gzip -c | wc -c'],
];
const STAGES = ['new', 'reload', 'reopen'];

/** In the page before its own scripts: notes every fetch of a module, checksum and compile, with its size and time. */
function spy() {
  const log = (self.__spy = []);
  const timed = (what, f, size) =>
    async function (...args) {
      const t = performance.now();
      const r = await f.apply(this, args);
      const bytes = size(args, r);
      if (bytes > 20000) log.push({ what, bytes, ms: performance.now() - t, at: t });
      return r;
    };
  WebAssembly.compile = timed('compile', WebAssembly.compile, (a) => a[0].byteLength || 0);
  const subtle = SubtleCrypto.prototype;
  subtle.digest = timed('sha', subtle.digest, (a) => a[1].byteLength || 0);
  const fetched = self.fetch;
  self.fetch = async function (...a) {
    const t = performance.now();
    const r = await fetched.apply(this, a);
    if (/[?&]sha=/.test(String(a[0]?.url || a[0]))) {
      const whole = r.arrayBuffer.bind(r);
      r.arrayBuffer = async () => {
        const b = await whole();
        log.push({ what: 'fetch', bytes: b.byteLength, ms: performance.now() - t, at: t });
        return b;
      };
    }
    return r;
  };
}

async function ready(page) {
  await page.evaluate(() => void (w || document.getElementById('start').click()));
  await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await page.waitForFunction(() => window.__uk?.wasi === 'ready', null, { timeout: 120000 });
  if (!(await page.evaluate(() => self.crossOriginIsolated))) throw new Error('the page is not cross-origin isolated');
  await page.waitForTimeout(4000); // the overlay's setup and the page's own preparations end
}
const exec = (page, command, timeout = 120000) =>
  page.evaluate(
    async ([command, timeout]) => {
      const t = performance.now();
      const from = self.__spy.length;
      const r = await window.__uk.vm.exec('sh', ['-c', `. /etc/profile; ${command}`], {
        user: 'root',
        cwd: '/root',
        timeout,
      });
      return {
        at: t,
        ms: performance.now() - t,
        code: r.exitCode,
        text: `${r.stdout}${r.stderr}`.slice(-400),
        spy: self.__spy.slice(from),
      };
    },
    [command, timeout],
  );

async function realPage(round) {
  const profile = profileDir();
  try {
    let { context, page } = await open(profile);
    for (const stage of STAGES) {
      if (stage === 'reopen') {
        await context.close();
        ({ context, page } = await open(profile));
      }
      if (stage === 'new' || stage === 'reopen') await page.addInitScript(spy);
      if (stage === 'reload') await page.reload();
      else await page.goto(`${SITE}/index.html?engine=unkernel`);
      await ready(page);
      const packages = PROGRAMS.map((p) => p[1])
        .filter(Boolean)
        .join(' ');
      const early = await page.evaluate(() => self.__spy.filter((x) => x.what === 'compile').map((x) => x.bytes));
      const here = await exec(page, 'command -v clang');
      if (here.code) {
        const r = await exec(page, `apk add ${packages} && command -v clang`, 400000);
        if (r.code) throw new Error(`apk add: exit ${r.code}: ${r.text}`);
        if (stage !== 'new') notes.set('the disk was not kept, programs installed again', stage);
      }
      if (round === 1) console.log(`${stage}: compiled before any command: ${early.join(', ') || 'nothing'}`);
      for (const [name, , command] of PROGRAMS)
        for (const turn of ['1st', '2nd', '3rd']) {
          const r = await exec(page, command);
          if (r.code) throw new Error(`${name}: exit ${r.code}: ${r.text}`);
          add(`page|${name}|${stage}|${turn}`, r.ms);
          if (turn !== '1st') continue;
          for (const what of ['fetch', 'sha', 'compile']) {
            const hits = r.spy.filter((x) => x.what === what);
            add(
              `page|${name}|${stage}|${what}`,
              hits.reduce((t, x) => t + x.ms, 0),
            );
            if (what !== 'compile' || !hits.length) continue;
            add(
              `page|${name}|size`,
              hits.reduce((t, x) => t + x.bytes, 0),
            );
            const done = hits.at(-1).at + hits.at(-1).ms - r.at;
            add(`page|${name}|${stage}|before`, done - hits.reduce((t, x) => t + x.ms, 0)); // Linux, the bytes, checksum
            add(`page|${name}|${stage}|after`, r.ms - done); // the program's own first run
          }
        }
    }
    await readTwoWays(page);
    await context.close();
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

/** The page asks for a module with fetch, so sw.js finds it in its cache; the page could read that cache itself. Both, in turns. */
async function readTwoWays(page) {
  const found = await page.evaluate(async () => {
    const cache = await caches.open('inkshell-files-1');
    const modules = (await cache.keys()).map((r) => r.url).filter((u) => /[?&]sha=/.test(u));
    const read = async (way, url) => {
      const t = performance.now();
      await (await (way === 'sw' ? fetch(url) : cache.match(url))).arrayBuffer();
      return performance.now() - t;
    };
    const out = [];
    for (let turn = 0; turn < 4; turn++)
      for (const url of modules)
        for (const way of turn % 2 ? ['sw', 'direct'] : ['direct', 'sw'])
          out.push([/([^/]+)\.wasm/.exec(url)[1], way, await read(way, url)]);
    return { out, controlled: !!navigator.serviceWorker.controller };
  });
  notes.set('the service worker answers for the page', String(found.controlled));
  for (const [name, way, ms] of found.out) add(`read|${name}|${way}`, ms);
}

// ---------------------------------------------------------------- part 2: the engine alone
const MODULES = ['clang', 'python3', 'coreutils', 'git', 'sqlite3', 'sed', 'grep', 'awk', 'diff', 'gzip'].filter((n) =>
  mirror.has(n),
);
const WAYS = ['bytes', 'stream', 'cache-stream'];

/** Compiles one module one way; the parts in ms. Runs in the page. */
async function compileOne([name, way]) {
  const url = `/_mod/${name}.wasm`;
  const now = () => performance.now();
  const cache = await caches.open('files');
  if (way !== 'stream' && !(await cache.match(url))) await cache.put(url, await fetch(url));
  let t = now();
  if (way === 'bytes') {
    const bytes = await (await cache.match(url)).arrayBuffer(); // as the page does today: sw.js answers from this cache
    const read = now() - t;
    t = now();
    await crypto.subtle.digest('SHA-256', bytes);
    const sha = now() - t;
    let gap = 0;
    let last = now();
    const tick = setInterval(() => {
      gap = Math.max(gap, now() - last);
      last = now();
    }, 1);
    t = now();
    self.kept = await WebAssembly.compile(bytes);
    const compile = now() - t;
    clearInterval(tick);
    gap = Math.max(gap, now() - last);
    t = now();
    self.kept = await WebAssembly.compile(bytes);
    return { read, sha, compile, again: now() - t, gap, size: bytes.byteLength };
  }
  if (way === 'stream') {
    self.kept = await WebAssembly.compileStreaming(fetch(url));
    const total = now() - t;
    t = now();
    self.kept = await WebAssembly.compileStreaming(fetch(url));
    return { total, again: now() - t };
  }
  self.kept = await WebAssembly.compileStreaming(cache.match(url));
  return { total: now() - t };
}

async function engineAlone() {
  for (const way of WAYS) {
    const profile = profileDir();
    try {
      let { context, page } = await open(profile);
      for (const stage of STAGES) {
        if (stage === 'reopen') {
          await context.close();
          ({ context, page } = await open(profile));
        }
        for (const name of MODULES) {
          await page.goto(`${SITE}/_empty.html`);
          if (stage === 'reload') {
            await page.evaluate(compileOne, [name, way]);
            await page.reload();
          }
          const r = await page.evaluate(compileOne, [name, way]);
          for (const part in r) add(`engine|${name}|${way}|${stage}|${part}`, r[part]);
        }
      }
      await context.close();
      add(`disk|${way}`, diskMB(profile));
    } finally {
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
  await otherWays();
  if (KIND === 'webkit') await tiers();
}

/** A module sent to a new Worker, compiled there and sent back, put in IndexedDB; the memory it holds. */
async function otherWays() {
  const profile = profileDir();
  const { context, page } = await open(profile);
  try {
    for (const name of MODULES) {
      await page.goto(`${SITE}/_empty.html`);
      const r = await page.evaluate(async (url) => {
        const bytes = await (await fetch(url)).arrayBuffer();
        const module = await WebAssembly.compile(bytes);
        const now = () => performance.now();
        const send = (worker) =>
          new Promise((done) => {
            const t = now();
            worker.onmessage = (e) => done({ total: now() - t, ...e.data });
            worker.postMessage(module);
          });
        const worker = new Worker('/_worker.js');
        const first = await send(worker);
        const second = await send(worker);
        const other = await send(new Worker('/_worker.js'));
        const idb = await new Promise((done) => {
          const q = indexedDB.open(`m${Math.random()}`, 1);
          q.onupgradeneeded = () => q.result.createObjectStore('s');
          q.onsuccess = () => {
            try {
              const put = q.result.transaction('s', 'readwrite').objectStore('s').put(module, 1);
              put.onsuccess = () => done('stored');
              put.onerror = () => done(String(put.error));
            } catch (e) {
              done(String(e));
            }
          };
        });
        return { first, second, other, idb };
      }, `/_mod/${name}.wasm`);
      add(`send|${name}|first`, r.first.ms);
      add(`send|${name}|second`, r.second.ms);
      add(`send|${name}|other`, r.other.ms);
      notes.set(`IndexedDB takes a compiled module`, r.idb);
      if (r.first.error) notes.set(`${name}: instance in the Worker`, r.first.error.slice(0, 120));
    }
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  for (const name of MODULES) await memory(name);
}

/** Resident memory of this browser's processes (MB), shared pages counted once. */
function pss() {
  let kb = 0;
  for (const pid of fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)))
    try {
      if (/node|MainThread/.test(fs.readFileSync(`/proc/${pid}/comm`, 'utf8'))) continue;
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (!/WebKit|WPE|MiniBrowser|chrom|headless/i.test(cmd)) continue;
      kb += +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1];
    } catch {}
  return kb / 1024;
}
async function memory(name) {
  const profile = profileDir();
  const { context, page } = await open(profile);
  try {
    await page.goto(`${SITE}/_empty.html`);
    await page.waitForTimeout(700);
    const before = pss();
    await page.evaluate(async (url) => {
      self.kept = await WebAssembly.compile(await (await fetch(url)).arrayBuffer());
    }, `/_mod/${name}.wasm`);
    await page.waitForTimeout(1500);
    add(`memory|${name}`, pss() - before);
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

// JavaScriptCore reads JSC_* from its environment. A person's Safari cannot be set this way: it only tells what the time is made of.
const TIERS = {
  'as it is': {},
  'no IPInt': { JSC_useWasmIPInt: '0' },
  'no BBQ': { JSC_useBBQJIT: '0' },
  'no OMG': { JSC_useOMGJIT: '0' },
  '1 compiler thread': { JSC_numberOfWasmCompilerThreads: '1' },
};
async function tiers() {
  for (const [label, env] of Object.entries({
    ...TIERS,
    'WebAssembly off (proof that the settings arrive)': { JSC_useWasm: '0' },
  })) {
    const profile = profileDir();
    const { context, page } = await open(profile, env);
    try {
      await page.goto(`${SITE}/_empty.html`);
      if (label.startsWith('WebAssembly off')) {
        notes.set(
          'settings of JavaScriptCore arrive in the page',
          String(await page.evaluate(() => typeof WebAssembly === 'undefined')),
        );
        continue;
      }
      for (const name of ['clang', 'python3', 'git'].filter((n) => mirror.has(n))) {
        const r = await page.evaluate(compileOne, [name, 'bytes']);
        add(`tier|${name}|${label}`, r.compile);
      }
    } catch (e) {
      notes.set(`setting ${label}`, String(e.message || e).slice(0, 160));
    } finally {
      await context.close().catch(() => {});
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
}

// ---------------------------------------------------------------- run
let version = '';
{
  const b = await type.launch();
  version = b.version();
  await b.close();
}
for (let round = 1; round <= ROUNDS; round++)
  for (const [part, f] of [
    ['engine', engineAlone],
    ['page', realPage],
  ]) {
    if (!PARTS.includes(part)) continue;
    const t = Date.now();
    try {
      await f(round);
      console.log(`round ${round} ${part}: ${Math.round((Date.now() - t) / 1000)} s`);
    } catch (e) {
      problems.push(`round ${round} ${part}: ${String(e?.message || e).slice(0, 500)}`);
      console.log(problems.at(-1));
    }
  }

const out = [
  '=== SUMMARY ===',
  `COMPILE-ONCE: ${problems.length ? `FAIL, ${problems.length} parts incomplete` : 'OK'}; ${KIND} ${version}; ${os.cpus()[0].model}, ${os.cpus().length} CPUs`,
  `medians of ${ROUNDS} rounds, ms, smaller is better`,
  ...problems,
];
if (PARTS.includes('page')) {
  out.push(
    '',
    'The real page. new = first page load, programs just installed; reload = the same tab again; reopen = browser closed and opened.',
    '',
  );
  out.push(
    ...table(
      [
        'program',
        'module bytes',
        ...STAGES.flatMap((s) => [
          `${s}: 1st`,
          '2nd',
          '3rd',
          'fetch',
          'sha',
          'compile',
          'until compile',
          'after compile',
        ]),
      ],
      PROGRAMS.map(([n]) => [
        n,
        show(`page|${n}|size`),
        ...STAGES.flatMap((s) =>
          ['1st', '2nd', '3rd', 'fetch', 'sha', 'compile', 'before', 'after'].map((k) => show(`page|${n}|${s}|${k}`)),
        ),
      ]),
    ),
  );
}
if (PARTS.includes('page')) {
  const read = [...samples.keys()].filter((key) => /^read\|.*\|sw$/.test(key)).map((key) => key.split('|')[1]);
  out.push(
    '',
    'The bytes of an installed module, asked for as today (fetch, answered by sw.js) and read from that same cache by the page:',
    '',
  );
  out.push(
    ...table(
      ['module', 'through sw.js', 'from the cache'],
      read.map((n) => [n, show(`read|${n}|sw`), show(`read|${n}|direct`)]),
    ),
  );
}
if (PARTS.includes('engine')) {
  const e = (n, way, stage, part) => show(`engine|${n}|${way}|${stage}|${part}`);
  out.push('', 'The engine alone, bytes as today (Cache API, checksum, WebAssembly.compile):', '');
  out.push(
    ...table(
      [
        'module',
        'bytes',
        'read',
        'sha',
        'compile: new',
        'same page again',
        'after reload',
        'after reopen',
        'longest stop of the page',
      ],
      MODULES.map((n) => [
        n,
        e(n, 'bytes', 'new', 'size'),
        e(n, 'bytes', 'new', 'read'),
        e(n, 'bytes', 'new', 'sha'),
        e(n, 'bytes', 'new', 'compile'),
        e(n, 'bytes', 'new', 'again'),
        e(n, 'bytes', 'reload', 'compile'),
        e(n, 'bytes', 'reopen', 'compile'),
        e(n, 'bytes', 'new', 'gap'),
      ]),
    ),
  );
  out.push('', 'Read and compile together (compileStreaming), from the network cache and from the Cache API:', '');
  out.push(
    ...table(
      [
        'module',
        'network: new',
        'same page again',
        'after reload',
        'after reopen',
        'Cache API: new',
        'after reload',
        'after reopen',
      ],
      MODULES.map((n) => [
        n,
        e(n, 'stream', 'new', 'total'),
        e(n, 'stream', 'new', 'again'),
        e(n, 'stream', 'reload', 'total'),
        e(n, 'stream', 'reopen', 'total'),
        ...STAGES.map((s) => e(n, 'cache-stream', s, 'total')),
      ]),
    ),
  );
  out.push('', 'A compiled module sent to a Worker, time to make the instance there; memory the module holds:', '');
  out.push(
    ...table(
      ['module', 'new Worker', 'same Worker again', 'another Worker', 'memory MB'],
      MODULES.map((n) => [
        n,
        show(`send|${n}|first`),
        show(`send|${n}|second`),
        show(`send|${n}|other`),
        show(`memory|${n}`),
      ]),
    ),
  );
  if (KIND === 'webkit') {
    out.push('', 'Compile with other settings of JavaScriptCore:', '');
    out.push(
      ...table(
        ['module', ...Object.keys(TIERS)],
        ['clang', 'python3', 'git'].map((n) => [n, ...Object.keys(TIERS).map((l) => show(`tier|${n}|${l}`))]),
      ),
    );
  }
  out.push('', `browser profile after all modules, MB: ${WAYS.map((x) => `${x} ${show(`disk|${x}`)}`).join(', ')}`);
}
out.push(...[...notes].map(([k, v]) => `${k}: ${v}`));
out.push(
  '',
  'Every round:',
  ...[...samples]
    .filter(([k]) => /\|compile$|\|1st$|\|2nd$|\|total$/.test(k))
    .map(([k, v]) => `${k}: ${v.map(Math.round).join(', ')}`),
);
console.log(out.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY)
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.slice(0, out.indexOf('Every round:')).join('\n') + '\n');
process.exit(problems.length ? 1 : 0);
