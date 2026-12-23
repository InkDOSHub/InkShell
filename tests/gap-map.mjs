// GAP-MAP: every part of realbench in the browser that takes more than 300 ms gets a name and a number.
// At each moment of a step exactly one thing is what the step waits for, so the parts add up to the step. The first one that
// is true counts: a program computes > its JavaScript set-up > a module is fetched or compiled > a Worker starts > the page
// takes the program in > its end > a call is on its way between Worker and page > Linux answers a call > none of these: Linux
// itself is at work (shell, fork, exec, BusyBox), also while programs only wait for each other.
// The timers are put into the page's files by this test's server, in memory; the site is not changed.
// Two runs in the same page: the second has its programs compiled and warm, so the difference is the price of the first run.
// Then small loops give the price of one fork, one BusyBox program and one WebAssembly program.
// It only measures: it is red when a run is incomplete, never because of a slow number.
// usage: LUA_TGZ=lua-5.4.6.tar.gz [BROWSER=webkit|chromium] [ROUNDS=3] [NATIVE='...'] node tests/gap-map.mjs
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mustBeIsolated, REAL_HEADERS } from './real-headers.mjs';

const playwright = await import(process.env.PW || 'playwright');
const KIND = process.env.BROWSER === 'chromium' ? 'chromium' : 'webkit';
const type = (playwright[KIND] ? playwright : playwright.default)[KIND];
const ROUNDS = +(process.env.ROUNDS || 3);
const LUA = process.env.LUA_TGZ;
const PORT = +(process.env.PORT || 8143);
const STEPS = ['extract', 'explore', 'edit', 'git', 'build', 'logs', 'python', 'sqlite', 'backup', 'script'];
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const root = process.cwd();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gap-map-'));

/** `text` with every [old, new] put in; an old text that is not there exactly once stops the test. */
function change(name, text, edits) {
  for (const [from, to] of edits) {
    if (text.split(from).length !== 2)
      throw new Error(`${name} changed: a timer does not fit any more: ${from.slice(0, 60)}`);
    text = text.replace(from, () => to);
  }
  return text;
}

// ---------------------------------------------------------------- the timers
const TIMERS = {
  'inkwasi.js': [
    [
      'prog.pf = profStart(srv, t0);',
      `{
    prog.pf = profStart(srv, t0);
    prog.gap = { pf: prog.pf, name: prog.argv0().split('/').pop(), calls: [], w: null, end: 0 };
    (globalThis.__gap ||= []).push(prog.gap);
  }`,
    ],
  ],
  'inkwasi-module.js': [
    [
      'if (prog.pf) prog.pf.comp = performance.now() - c0;',
      'if (prog.pf) { prog.pf.comp = performance.now() - c0; prog.pf.c0 = c0; }',
    ],
  ],
  'inkwasi-program.js': [
    [
      'const rep = await link.call(nr, a, data, outLen);',
      'const g0 = performance.now(); const rep = await link.call(nr, a, data, outLen); this.gap?.calls.push(g0, performance.now(), nr);',
    ],
    [
      "if (m.type === 'prof') profOfWorker",
      "if (m.type === 'gap') { if (this.gap) this.gap.w = m; return; }\n    if (m.type === 'prof') profOfWorker",
    ],
    ['if (this.pf) profEnd(', 'if (this.gap) this.gap.end = performance.now();\n    if (this.pf) profEnd('],
  ],
  'inkwasi-worker.js': [
    [
      'onMsg(async (m) => {',
      'onMsg(async (m) => {\n  const G = [], M = [["message", performance.now()]];\n  globalThis.__imp = [0, 0];',
    ],
    [
      'const c0 = PR ? performance.now() : 0;\n    ctl[1] = to;',
      'const c0 = PR ? performance.now() : 0, g0 = performance.now();\n    ctl[1] = to;',
    ],
    ['    if (gone) {\n', '    G.push(g0, performance.now(), nr);\n    if (gone) {\n'],
    ['      prof,\n      slots:', '      prof: (e) => M.push([e, performance.now()]),\n      slots:'],
    [
      "post({ type: 'done', code });",
      "post({ type: 'gap', origin: performance.timeOrigin, marks: M, calls: G, js: globalThis.__imp });\n  post({ type: 'done', code });",
    ],
  ],
  // the time inside the functions that a program imports (calls to Linux included; they are taken off later)
  'wasi.js': [
    [
      'for (const i of wanted) if (!imports[i.module]) imports[i.module] = {};',
      `for (const i of wanted) if (!imports[i.module]) imports[i.module] = {};
  if (globalThis.__imp)
    for (const m of new Set(Object.values(imports)))
      for (const k in m)
        if (typeof m[k] === 'function') {
          const f = m[k], I = globalThis.__imp;
          m[k] = (...a) => {
            const t = performance.now();
            try { return f(...a); } finally { I[0] += performance.now() - t; I[1]++; }
          };
        }`,
    ],
  ],
  'uk-kernel.js': [
    [
      'router.write(b);\n',
      'const g0 = performance.now(); router.write(b); (globalThis.__out ||= []).push([g0, performance.now(), new TextDecoder().decode(b)]);\n',
    ],
  ],
};
const patched = new Map(
  Object.entries(TIMERS).map(([name, edits]) => [
    name,
    Buffer.from(change(name, fs.readFileSync(path.join(root, name), 'utf8'), edits)),
  ]),
);

// realbench with a line before and after each step, and what the kernel counted: processes made, user/system/idle time.
// The counting uses only what the shell has built in.
const RB = path.join(work, 'realbench');
const COUNT =
  'kstat() { while read -r k a b c i w x; do case $k in cpu) cpu="$a $b $c $i $w" ;; ctxt) sw=$a ;; processes) made=$a ;; esac; done < /proc/stat; }\n';
const UNITS = `
if [ -n "$GAP_UNITS" ]; then
  unit() { kstat; echo "@k $1 $made $sw $cpu"; echo "@s $1"; $2; echo "@e $1"; kstat; echo "@K $1 $made $sw $cpu"; }
  u_loop() { i=0; while [ $i -lt 100 ]; do i=$((i + 1)); done; }
  u_fork() { i=0; while [ $i -lt 100 ]; do (:); i=$((i + 1)); done; }
  u_subst() { i=0; while [ $i -lt 100 ]; do x=$(echo a); i=$((i + 1)); done; }
  u_pipe() { i=0; while [ $i -lt 100 ]; do echo a | :; i=$((i + 1)); done; }
  u_busybox() { i=0; while [ $i -lt 100 ]; do busybox true; i=$((i + 1)); done; }
  u_wasm() { i=0; while [ $i -lt 100 ]; do /usr/local/bin/wc -l /dev/null > /dev/null; i=$((i + 1)); done; }
  u_mv() { i=0; : > u.a; while [ $i -lt 50 ]; do mv u.a u.b; mv u.b u.a; i=$((i + 1)); done; }
  for u in loop fork subst pipe busybox wasm mv; do unit $u u_$u; done
fi
`;
fs.writeFileSync(
  RB,
  change('realbench', fs.readFileSync(path.join(root, 'overlay/usr/local/bin/realbench'), 'utf8'), [
    ['step() {\n', `${COUNT}step() {\n`],
    [
      '  s=$(now); out=$($fn 2>&1); e=$(now);',
      '  kstat; echo "@k $nm $made $sw $cpu"; s=$(now); echo "@s $nm"; out=$($fn 2>&1); echo "@e $nm"; e=$(now); kstat; echo "@K $nm $made $sw $cpu";',
    ],
    ['echo "total of $n steps:', `${UNITS}echo "total of $n steps:`],
  ]),
);

const server = http
  .createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile())
      return void res.writeHead(404).end();
    const whole = patched.get(path.relative(root, file)) || fs.readFileSync(file);
    const head = {
      ...REAL_HEADERS,
      'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!range) return void res.writeHead(200, { ...head, 'content-length': whole.length }).end(whole);
    const start = range[1] ? +range[1] : whole.length - +range[2];
    const end = range[1] && range[2] ? Math.min(+range[2], whole.length - 1) : whole.length - 1;
    res
      .writeHead(206, {
        ...head,
        'content-range': `bytes ${start}-${end}/${whole.length}`,
        'content-length': end - start + 1,
      })
      .end(whole.subarray(start, end + 1));
  })
  .listen(PORT);

// ---------------------------------------------------------------- one page
async function inPage(work) {
  const browser = await type.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(`http://localhost:${PORT}/index.html?engine=unkernel&wasiprof=2`);
    await page.evaluate(() => void (w || document.getElementById('start').click()));
    await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
    await page.waitForFunction(() => window.__uk?.wasi === 'ready', null, { timeout: 120000 });
    await mustBeIsolated(page);
    for (const [name, file] of [
      ['/tmp/lua.tgz', LUA],
      ['/tmp/rb', RB],
    ])
      await page.evaluate(
        ([name, b64]) => {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          w.postMessage({ type: 'put', name, file: new File([bytes], 'x') });
        },
        [name, fs.readFileSync(file).toString('base64')],
      );
    const size = fs.statSync(LUA).size + fs.statSync(RB).size;
    await typed(
      page,
      `while [ "$(cat /tmp/lua.tgz /tmp/rb 2>/dev/null | wc -c)" != ${size} ]; do sleep 1; done`,
      60000,
    );
    return await work(page, browser.version());
  } finally {
    await browser.close().catch(() => {});
  }
}
let typedCount = 0;
/** Types a command on the terminal and waits for its end; what the programs and the terminal did meanwhile. */
async function typed(page, command, ms) {
  const end = `END${++typedCount}-2`;
  await page.evaluate(() => {
    globalThis.__gap = [];
    globalThis.__out = [];
  });
  await page.evaluate((t) => send(t), `${command}; echo END${typedCount}-$((1+1))\r`);
  await page.waitForFunction(
    (end) =>
      (globalThis.__out || [])
        .slice(-40)
        .map((x) => x[2])
        .join('')
        .includes(end),
    end,
    { timeout: ms, polling: 1000 },
  );
  await page.waitForTimeout(1000); // the last Workers' reports
  return page.evaluate(() => {
    const t = performance.now();
    for (let i = 0; i < 20000; i++) performance.now();
    return {
      programs: globalThis.__gap,
      out: globalThis.__out,
      origin: performance.timeOrigin,
      clock: (performance.now() - t) / 20000,
    };
  });
}

// ---------------------------------------------------------------- from timers to parts
const PARTS = [
  'programs compute',
  'JavaScript of the calls',
  'set-up and instantiate',
  'fetch and compile a module',
  'Worker starts',
  'page takes a program in',
  'end of a program',
  'call: Worker to page',
  'call: page to Worker',
  'call: Linux answers',
  'Linux itself',
];
const [COMPUTE, JSCALL, SETUP, COMPILE, WORKER, HELLO, END, WAKE1, WAKE2, GUEST, LINUX] = PARTS.keys();
const WAITING = new Set([0, 1, 7, 61]); // read, write, poll, wait4: over 1 ms they wait for another program
const NAMES = {
  0: 'read',
  1: 'write',
  3: 'close',
  4: 'stat',
  5: 'fstat',
  6: 'lstat',
  7: 'poll',
  8: 'lseek',
  16: 'ioctl',
  17: 'pread',
  18: 'pwrite',
  22: 'pipe',
  32: 'dup',
  33: 'dup2',
  59: 'execve',
  61: 'wait4',
  72: 'fcntl',
  77: 'ftruncate',
  79: 'getcwd',
  82: 'rename',
  83: 'mkdir',
  87: 'unlink',
  90: 'chmod',
  217: 'getdents',
  257: 'openat',
  262: 'fstatat',
  263: 'unlinkat',
  293: 'pipe2',
  1000: 'statbatch',
  1001: 'spawn',
  1002: 'prefetch',
  1003: 'openread',
};

/** What a program did, as [from, to, part] in the page's clock. */
function intervals(p, origin, kinds) {
  const list = [];
  const { pf } = p;
  const end = p.end || pf.exit || pf.t0;
  const put = (a, b, part) => b > a && list.push([a, b, part]);
  const compiled = pf.c0 ? pf.c0 + pf.comp : 0;
  put(pf.t0, pf.launch || end, HELLO);
  if (compiled) put(pf.c0, compiled, COMPILE);
  if (!pf.launch) return list;
  const g = p.w;
  if (!g) {
    // stopped from outside: only the page's side is known
    put(pf.launch, pf.first || end, WORKER);
    if (pf.first) put(pf.first, pf.exit || end, COMPUTE);
    return list;
  }
  const at = (t) => t + g.origin - origin;
  const mark = (name) => g.marks.find((m) => m[0].startsWith(name))?.[1];
  const running = at(mark('inst') ?? g.marks.at(-1)[1]);
  put(pf.launch, at(g.marks[0][1]), WORKER);
  const page = p.calls.length === g.calls.length - 3 || p.calls.length === g.calls.length ? p.calls : null; // exit has no page side
  let from = at(g.marks[0][1]);
  let inside = 0;
  let after = 0;
  for (let i = 0; i < g.calls.length; i += 3) {
    const [a, b, nr] = [at(g.calls[i]), at(g.calls[i + 1]), g.calls[i + 2]];
    if (a < running) put(from, Math.min(a, running), SETUP);
    if (a > running) {
      put(Math.max(from, running), a, COMPUTE);
      if (from < running) put(from, running, SETUP);
      after += b - a;
    }
    from = b;
    if (nr === 231) break;
    const guest = page && page[i] !== undefined ? page[i + 1] - page[i] : b - a;
    const w1 = page && page[i] !== undefined ? Math.max(0, Math.min(page[i] - a, b - a - guest)) : 0;
    const waits = WAITING.has(nr) && guest > 1;
    put(a, a + w1, WAKE1);
    put(a + w1, a + w1 + guest, waits ? LINUX : GUEST);
    put(a + w1 + guest, b, WAKE2);
    if (kinds) {
      const k = (kinds[NAMES[nr] || nr] ||= { n: 0, wake: 0, guest: 0, waits: 0 });
      k.n++;
      k.wake += b - a - guest;
      if (waits) k.waits += guest;
      else k.guest += guest;
    }
    inside++;
  }
  put(from, end, END);
  // the functions of our JavaScript under the program's calls: known as a sum, so taken from its computing in proportion
  const own = list.filter((x) => x[2] === COMPUTE).reduce((t, x) => t + x[1] - x[0], 0);
  const js = Math.max(0, Math.min(own, g.js[0] - after));
  p.jsShare = own ? js / own : 0;
  p.nCalls = inside;
  return list;
}

/** One step as parts that add up to it. */
function partsOf(programs, from, to, origin) {
  const parts = new Array(PARTS.length).fill(0);
  const byProgram = {};
  const byJs = {};
  const kinds = {};
  const inStep = programs.filter((p) => p.pf.t0 >= from && p.pf.t0 < to);
  const list = inStep
    .flatMap((p) =>
      intervals(p, origin, (kinds[p.name] ||= {})).map(([a, b, part]) => [Math.max(a, from), Math.min(b, to), part, p]),
    )
    .filter((x) => x[1] > x[0]);
  const times = [...new Set([from, to, ...list.flatMap((x) => [x[0], x[1]])])].sort((a, b) => a - b);
  list.sort((x, y) => x[0] - y[0]);
  let next = 0;
  let live = [];
  for (let i = 0; i + 1 < times.length; i++) {
    const [a, b] = [times[i], times[i + 1]];
    while (next < list.length && list[next][0] <= a) live.push(list[next++]);
    live = live.filter((x) => x[1] > a);
    let best = null;
    for (const x of live) if (!best || x[2] < best[2]) best = x;
    const part = best ? best[2] : LINUX;
    if (part === COMPUTE) {
      parts[JSCALL] += (b - a) * best[3].jsShare;
      parts[COMPUTE] += (b - a) * (1 - best[3].jsShare);
      byJs[best[3].name] = (byJs[best[3].name] || 0) + (b - a) * best[3].jsShare;
      byProgram[best[3].name] = (byProgram[best[3].name] || 0) + (b - a) * (1 - best[3].jsShare);
    } else parts[part] += b - a;
  }
  return {
    ms: to - from,
    parts,
    byProgram,
    byJs,
    imports: inStep.reduce((t, p) => ((t[p.name] = (t[p.name] || 0) + (p.w?.js[1] || 0)), t), {}),
    kinds,
    programs: inStep.length,
    names: inStep.map((p) => p.name),
  };
}

/** The marks of realbench in the terminal's output: { step: { from, to, made, sw, cpu } }. */
function marksOf(run) {
  const text = run.out.map((x) => x[2]).join('');
  const starts = [];
  let n = 0;
  for (const x of run.out) {
    starts.push([n, x[0]]);
    n += x[2].length;
  }
  const time = (i) => starts.findLast((s) => s[0] <= i)[1];
  const steps = {};
  for (const m of text.matchAll(/^@([sekK]) (\w+)(.*)\r?$/gm)) {
    const s = (steps[m[2]] ||= {});
    if (m[1] === 's') s.from = time(m.index);
    else if (m[1] === 'e') s.to = time(m.index);
    else s[m[1]] = m[3].trim().split(' ').map(Number);
  }
  const line = /REALBENCH v\d+ \S+ (.*?) total=(\d+) ok=(\d+)\/(\d+)/.exec(text);
  if (!line || line[3] !== line[4]) throw new Error(`realbench incomplete: ${text.slice(-500)}`);
  return {
    steps,
    total: +line[2],
    said: Object.fromEntries(
      line[1]
        .trim()
        .split(/\s+/)
        .map((x) => [x.split('=')[0], parseFloat(x.split('=')[1])]),
    ),
  };
}
function readRun(run) {
  const { steps, total, said } = marksOf(run);
  const out = { total, said, clock: run.clock, steps: {}, terminal: run.out.reduce((t, x) => t + x[1] - x[0], 0) };
  for (const [name, s] of Object.entries(steps)) {
    if (!s.from || !s.to) throw new Error(`no marks of ${name}`);
    out.steps[name] = { ...partsOf(run.programs, s.from, s.to, run.origin), kernel: s.K.map((x, i) => x - s.k[i]) };
  }
  out.noReport = run.programs.filter((p) => p.pf.launch && !p.w).length;
  return out;
}

// ---------------------------------------------------------------- the rounds
const native = [];
const first = [];
const second = [];
let version = '';
const problems = [];
const COMMAND = 'REALBENCH_TGZ=/tmp/lua.tgz sh /tmp/rb';
for (let round = 1; round <= ROUNDS; round++)
  try {
    if (process.env.NATIVE) {
      const text = execSync(process.env.NATIVE, {
        env: { ...process.env, RB },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      native.push(/REALBENCH .*/.exec(text)[0]);
    }
    await inPage(async (page, v) => {
      version = v;
      first.push(readRun(await typed(page, COMMAND, 600000)));
      second.push(readRun(await typed(page, `GAP_UNITS=1 ${COMMAND}`, 600000)));
    });
    console.log(
      `round ${round}: native ${/total=\d+/.exec(native.at(-1) || '')}, first run ${first.at(-1).total}, second ${second.at(-1).total} ms`,
    );
  } catch (e) {
    problems.push(`round ${round}: ${String(e?.message || e).slice(0, 700)}`);
    console.log(problems.at(-1));
  }

// ---------------------------------------------------------------- the tables
const median = (list) => {
  const v = list.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : NaN;
};
const mid = (runs, f) => median(runs.map(f));
const ms = (x) => (Number.isFinite(x) ? String(Math.round(x)) : '-');
const nativeMs = (s) => median(native.map((t) => parseFloat(new RegExp(` ${s}=([0-9.]+)`).exec(t)?.[1])));
const sumSteps = (r, f) => STEPS.reduce((t, s) => t + f(r.steps[s]), 0);
const lines = [];
const table = (head, rows) =>
  lines.push(
    '',
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  );

table(
  ['part', 'first run', 'second run', 'difference'],
  [
    ...PARTS.map((name, i) => [
      name,
      mid(first, (r) => sumSteps(r, (s) => s.parts[i])),
      mid(second, (r) => sumSteps(r, (s) => s.parts[i])),
    ]),
    [
      'between the steps (realbench reads its clock)',
      mid(first, (r) => r.total - sumSteps(r, (s) => s.ms)),
      mid(second, (r) => r.total - sumSteps(r, (s) => s.ms)),
    ],
    ['**total that realbench says**', mid(first, (r) => r.total), mid(second, (r) => r.total)],
  ].map(([n, a, b]) => [n, ms(a), ms(b), ms(a - b)]),
);
for (const [title, runs] of [
  ['first run', first],
  ['second run', second],
])
  table(
    [`${title}: step`, 'native', 'said', ...PARTS],
    STEPS.map((s) => [
      s,
      ms(nativeMs(s)),
      ms(mid(runs, (r) => r.said[s])),
      ...PARTS.map((_, i) => ms(mid(runs, (r) => r.steps[s].parts[i]))),
    ]),
  );
const names = [
  ...new Set([...first, ...second].flatMap((r) => STEPS.flatMap((s) => Object.keys(r.steps[s].byProgram)))),
];
table(
  [
    'programs compute',
    'started',
    'first run',
    'second run',
    'difference',
    'JavaScript of its calls, first run',
    'imported functions called',
  ],
  names
    .map((n) => [
      n,
      mid(first, (r) => sumSteps(r, (s) => s.names.filter((x) => x === n).length)),
      mid(first, (r) => sumSteps(r, (s) => s.byProgram[n] || 0)),
      mid(second, (r) => sumSteps(r, (s) => s.byProgram[n] || 0)),
      mid(first, (r) => sumSteps(r, (s) => s.byJs[n] || 0)),
      mid(first, (r) => sumSteps(r, (s) => s.imports[n] || 0)),
    ])
    .filter((r) => r[2] > 20 || r[3] > 20 || r[4] > 20)
    .sort((x, y) => y[2] - x[2])
    .map(([n, k, a, b, js, i]) => [n, k, ms(a), ms(b), ms(a - b), ms(js), i]),
);
// the calls, all of them, also those that ran beside something else: they do not add up to the time of a step
const callRows = [];
for (const who of ['git', 'all']) {
  const total = (r, k, f) =>
    sumSteps(r, (s) =>
      Object.entries(s.kinds).reduce((t, [n, m]) => t + (who === 'all' || n === who ? m[k]?.[f] || 0 : 0), 0),
    );
  const kinds = [
    ...new Set(
      first.flatMap((r) => STEPS.flatMap((s) => Object.values(r.steps[s].kinds).flatMap((m) => Object.keys(m)))),
    ),
  ];
  for (const k of kinds) {
    const row = ['n', 'wake', 'guest', 'waits'].map((f) => mid(first, (r) => total(r, k, f)));
    if (row[1] + row[2] + row[3] > (who === 'git' ? 15 : 40)) callRows.push([who, k, ...row]);
  }
}
table(
  [
    'calls, first run',
    'kind',
    'n',
    'ms between Worker and page',
    'ms in Linux',
    'ms in Linux, waiting for a program',
    'ms per call: way',
    'ms per call: Linux',
  ],
  callRows
    .sort((x, y) => (x[0] === y[0] ? y[3] + y[4] - x[3] - x[4] : x[0] < y[0] ? 1 : -1))
    .map((r) => [
      ...r.map((x) => (typeof x === 'number' ? ms(x) : x)),
      (r[3] / r[2]).toFixed(2),
      (r[4] / r[2]).toFixed(2),
    ]),
);
const kernelRow = (runs, s) =>
  [0, 1, 2, 4, 5, 6].map((i) => ms(mid(runs, (r) => r.steps[s]?.kernel[i] * (i > 1 ? 10 : 1))));
table(
  [
    'second run: Linux says',
    'ms',
    'WebAssembly programs',
    'Linux itself',
    'processes',
    'switches',
    'user ms',
    'system ms',
    'idle ms',
    'iowait ms',
  ],
  [...STEPS, 'loop', 'fork', 'subst', 'pipe', 'busybox', 'wasm', 'mv'].map((s) => [
    STEPS.includes(s) ? s : `100 x ${s}`,
    ms(mid(second, (r) => r.steps[s]?.ms)),
    ms(mid(second, (r) => r.steps[s]?.programs)),
    ms(mid(second, (r) => r.steps[s]?.parts[LINUX])),
    ...kernelRow(second, s),
  ]),
);
const totals = (runs) => runs.map((r) => r.total).join(', ');
const nativeTotals = native.map((t) => /total=(\d+)/.exec(t)?.[1]);
const timersCost = (r) => 2 * r.clock * sumSteps(r, (s) => Object.values(s.imports).reduce((a, b) => a + b, 0));
const text = [
  '=== SUMMARY ===',
  `GAP-MAP: ${problems.length ? `FAIL, ${problems.length} parts incomplete` : 'OK'}; ${KIND} ${version}; ${os.cpus()[0].model}, ${os.cpus().length} CPUs`,
  `medians of ${ROUNDS} rounds, ms, smaller is better`,
  `totals: first run ${totals(first)}; second run ${totals(second)}; native ${nativeTotals.join(', ')}`,
  `programs without a report of their own: ${first.map((r) => r.noReport).join(', ')}`,
  `terminal output, page side: ${ms(mid(first, (r) => r.terminal))} ms; the timers' own cost: ${ms(mid(first, timersCost))} ms`,
  ...problems,
  ...lines,
].join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
server.close();
fs.rmSync(work, { recursive: true, force: true });
process.exit(problems.length ? 1 : 0);
