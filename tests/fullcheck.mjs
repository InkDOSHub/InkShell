// item FULLCHECK-PREP: existing browser tests, each run once per engine on the same machine, and what changed between the engines.
// usage: BROWSER=webkit QUERIES='default kwemu=ldarc=0' node tests/fullcheck.mjs ITEM|GROUP ...   (BROWSER=node: group node)      (LIST=1: only list them)
//   QUERIES: page queries, space between them; the first one is the reference. REPS: rounds, engines interleaved (times: median).
//   GATE=ref: only the reference decides the exit code (a measurement); default: every engine must pass. LOGS=dir (fullcheck-logs).
// tests/page-q.mjs puts the query in the page and proves by `uname -v` which kernel ran; a run without that proof is a FAIL.
// Every log goes to stdout as the test writes it, so one query behaves as running the test alone.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const E = process.env,
  BROWSER = E.BROWSER || 'webkit',
  REPS = +(E.REPS || 1),
  LOGS = E.LOGS || 'fullcheck-logs';
const QUERIES = (E.QUERIES || 'default').trim().split(/\s+/);
// g group, t limit in minutes, f file (default: the item's name), env, only: one browser, prep: files the workflow must fetch first
const T = {
  'compat-score': { g: 'bench', t: 55 },
  'realbench-ci': { g: 'bench', t: 30, prep: 'LUA_TGZ' },
  'page-unkernel': { g: 'base', t: 16, only: 'chromium', prep: 'tests/jq.wasm' },
  'b2-overlay': { g: 'base', t: 8 },
  'b2-calibrate': { g: 'base', t: 14 },
  'boot-polish': { g: 'base', t: 12 },
  erase: { g: 'base', t: 5 },
  'help-man': { g: 'base', t: 10 },
  'os-base': { g: 'base', t: 25 },
  'st1-selftest': { g: 'base', t: 16 },
  'dev-check': { g: 'base', t: 25 },
  'mem-ceiling': {
    g: 'base',
    t: 35,
    env: { MEM: '0', COI: '1', LAPS: '2' },
    webkit: { WANT: '320' },
    chromium: { WANT: '1024' },
  },
  'xeos-mem2': { g: 'base', t: 12, env: { XM_STUB: '0' } },
  'mon-cost': { g: 'base', t: 30 },
  'm14-files': { g: 'disk', t: 6 },
  'data-small': { g: 'disk', t: 30, f: 'stab-big', env: { VARIANT: 'small', A_MB: '192', B_SKIP: '1' } },
  // data-base, data-opfs2-migrate: WebKit only, as in their own workflow data-opfs.yml (FULL-CHECK 51489579935 ran them on Chromium
  // for the first time: the 1500 MB cap is WebKit's, and Chromium keeps /data in IndexedDB unless ?dataopfs=1, so there is no move)
  'data-base': { g: 'disk', t: 30, f: 'stab-big', env: { VARIANT: 'base', A_MB: '1024', B_SKIP: '1' }, only: 'webkit' },
  'mnt-big': {
    g: 'disk',
    t: 18,
    f: 'stab-big',
    env: { A_SKIP: '1', B_MB: '1024', HASHMEM: '1', HMHOME: '512', COI: '1' },
  },
  'data-opfs2-migrate': { g: 'disk', t: 15, only: 'webkit' },
  'disk-wk': { g: 'disk', t: 45 },
  'mnt-remember': { g: 'disk', t: 8 },
  'door-mirror': { g: 'disk', t: 8 },
  'read-fast': { g: 'disk', t: 15, prep: 'HASHSUM' },
  's1-swap': { g: 'disk', t: 25 },
  's3-swap': { g: 'disk', t: 58, env: { S3_MEM: '640', CAP: '1600' } },
  's4-giveback': { g: 'disk', t: 27 },
  'storage-denied': { g: 'disk', t: 20 },
  'disk-safe': { g: 'disk', t: 45 },
  'move-cut': { g: 'disk', t: 30 },
  'term-open': { g: 'term', t: 10 },
  'term-awake': { g: 'term', t: 12 },
  'type-lost': { g: 'term', t: 20, env: { LINES: '100', LOAD: '0', HEADED: '1' } },
  'echo-nl': { g: 'term', t: 20 },
  'idle-net0': { g: 'term', t: 8, env: { NET: '0', IDLE: '60' } },
  'catup-page': { g: 'term', t: 12, env: { AWK: 'busybox', CODE: 'pr', SWAPDISK: '1' } },
  'dash-subst': { g: 'term', t: 8 },
  'm19-nonblocking-pipe': { g: 'term', t: 20 },
  'stab-session': { g: 'term', t: 30 },
  // saved sessions; in Chromium with both disks in OPFS, as term-snap.yml does
  'term-snap': {
    g: 'snap',
    t: 30,
    env: { Q: 'net=0', BIG: '0', UI: '1' },
    chromium: { Q: 'net=0&swapdisk=1&dataopfs=1' },
  },
  'term-snap-500': {
    g: 'snap',
    t: 30,
    f: 'term-snap',
    env: { Q: 'net=0', BIG: '500', UI: '1', ONE: '1' },
    chromium: { Q: 'net=0&swapdisk=1&dataopfs=1' },
  },
  'snap-snd': { g: 'snap', t: 25 },
  cc: { g: 'prog', t: 40 },
  'mac-cmds': { g: 'prog', t: 10 },
  'mac-cmds2': { g: 'prog', t: 20 },
  'mac-cmds3': { g: 'prog', t: 20 },
  'term-video': { g: 'prog', t: 75, prep: 'tests/ffmpeg.wasm' },
  ping: { g: 'net', t: 20 },
  apkresume: { g: 'net', t: 17 },
  netresume: { g: 'net', t: 15 },
  offline1: { g: 'net', t: 15 },
  'net2-relay-session': { g: 'net', t: 22 },
  'vk-on': { g: 'gfx', t: 15, env: { VK: '1', HEADED: '1' }, only: 'chromium' },
  'disp-wl': { g: 'gfx', t: 15, env: { WLEXT: '1', VK: '1', HEADED: '1' } },
  gfxtest: { g: 'gfx', t: 25, env: { HEADED: '1' } },
  'cts-pipeline': {
    g: 'cts',
    t: 60,
    f: 'vk-cts',
    only: 'chromium',
    env: { HEADED: '1', CTS_GREP: '^dEQP-VK\\.pipeline\\.', CTS_RUNNER_LOCAL: '1', CTS_DEADLINE_S: '3000' },
  },
  soak: { g: 'soak', t: 130, env: { HEADED: '1' }, chromium: { VK: '1' } }, // SOAK_MIN: minutes per engine
};
// the catalog programs in the same guest under Node (npm `unkernel`, the same .wasm as vendor/unkernel): the page's
// kernel is put in the package. Which catalog files a test needs is read from its own workflow. No `kwemu=` there: such a query is skipped.
const NODE =
  'as1-ashell as2-gawk as3a-tools as3b-yq as3c-fq as3d-sg as4-xml as6b-graphviz bash-wasm call-trim close-lazy dash-sub env-f5f6 fast-dispatch ' +
  'find-root hello-prefetch js-jit ls-lr m3-catalog m4-fs open-read overlay-guest py-edit sh-sigfd sh-wasm spawn-fast stale-refresh sub-self';
for (const k of NODE.split(' ')) T[k] = { g: 'node', t: 20, node: true, only: 'node' };
const KERNEL = 'vendor/unkernel-jit2/unkernel.wasm';
const TMP = E.RUNNER_TEMP || '/tmp';
function nodePrep(item) {
  // -> { args, cwd } and the engine line that page-q.mjs gives for a page
  const to = 'node_modules/unkernel/dist/unkernel.wasm',
    id = (f) => (/Linux version [^\0]*? (#[0-9a-f]{12}) /.exec(fs.readFileSync(f).toString('latin1')) || [])[1];
  if (!fs.existsSync(to)) throw new Error('npm i unkernel first (the version in .github/workflows/guest-programs.yml)');
  fs.copyFileSync(KERNEL, to);
  const run = `$GITHUB_WORKSPACE/tests/${item}.mjs`,
    wf =
      fs
        .readdirSync('.github/workflows')
        .map((f) => fs.readFileSync('.github/workflows/' + f, 'utf8'))
        .find((t) => t.includes(run)) || '';
  // the mount folder the test gets: m3, or its own name in a joined workflow (item CI-TIDY)
  const mnt = (new RegExp(run.replace(/[$.]/g, '\\$&') + ' \\$RUNNER_TEMP/([\\w-]+)').exec(wf) || [])[1] || 'm3',
    need = new RegExp('m3-prep\\.sh \\$RUNNER_TEMP/' + mnt + ' ([^\\n|&]+)').exec(wf),
    dir = path.join(TMP, mnt);
  if (need) {
    const r = spawnSync('sh', ['tests/m3-prep.sh', dir, ...need[1].trim().split(/\s+/)], {
      encoding: 'utf8',
      timeout: 600000,
    });
    if (r.status) throw new Error('m3-prep: ' + r.stderr.slice(-300));
  }
  const flags = spawnSync(process.execPath, ['--v8-options'], { encoding: 'utf8' }).stdout.includes(
    '--experimental-wasm-exnref',
  )
    ? ['--experimental-wasm-exnref']
    : []; // as those workflows do
  return {
    flags,
    args: need ? [dir] : [],
    line: `[page-q] engine OK jit2 ${id(to)} | the npm package's file under Node`,
  };
}
// PLAN=1: the job list of .github/workflows/fullcheck.yml, long jobs first; ONLY='disk soak help-man': only these groups or tests
if (E.PLAN) {
  const q = QUERIES.join(' '),
    jobs = [];
  for (const browser of ['chromium', 'webkit'])
    for (const one of QUERIES)
      jobs.push({ name: `soak ${browser} ${one}`, items: 'soak', browser, queries: one, reps: '1' });
  jobs.push({
    name: 'node catalog',
    items: 'node',
    browser: 'node',
    queries: QUERIES.filter((x) => x === 'default').join(' '),
    reps: '1',
  });
  jobs.push({ name: 'cts chromium', items: 'cts', browser: 'chromium', queries: q, reps: '1' });
  for (const items of ['base', 'disk', 'compat-score', 'realbench-ci', 'term', 'prog', 'net', 'snap', 'gfx'])
    for (const browser of ['chromium', 'webkit'])
      jobs.push({
        name: `${items} ${browser}`,
        items,
        browser,
        queries: q,
        reps: items === 'realbench-ci' ? '3' : '1',
      });
  const only = (E.ONLY || '').split(/[\s,]+/).filter(Boolean);
  for (const k of only)
    if (!jobs.some((j) => j.items === k)) {
      // a single test
      if (!T[k]) {
        console.error(`no group or test named ${k}`);
        process.exit(2);
      }
      for (const browser of T[k].only ? [T[k].only] : ['chromium', 'webkit'])
        jobs.push({ name: `${k} ${browser}`, items: k, browser, queries: q, reps: '1' });
    }
  console.log(JSON.stringify(jobs.filter((j) => (only.length ? only.includes(j.items) : true))));
  process.exit(0);
}
const names = process.argv
  .slice(2)
  .flatMap((a) => (T[a] ? [a] : Object.keys(T).filter((k) => T[k].g === a)))
  .filter((k) => !T[k].only || T[k].only === BROWSER);
if (E.LIST) {
  for (const k of names) console.log(`${T[k].g} ${k}${T[k].prep ? ' needs ' + T[k].prep : ''}`);
  process.exit(0);
}
if (!names.length) {
  console.log('no such item or group for ' + BROWSER + ': ' + process.argv.slice(2).join(' '));
  process.exit(2);
}
fs.mkdirSync(LOGS, { recursive: true });

const run = (item, query, rep) =>
  new Promise((done) => {
    const x = T[item],
      t0 = Date.now(),
      log = path.join(LOGS, `${item}.${BROWSER}.${query.replace(/[^\w=.-]/g, '_')}.${rep}.log`);
    console.log(`\n##### ${item} [${BROWSER}] ${query}, round ${rep} #####`);
    let np = null;
    if (x.node)
      try {
        if (query !== 'default') throw new Error('no such engine under Node'); // one engine since JIT1-ARCHIVE (KERNEL)
        np = nodePrep(item);
        console.log(np.line);
      } catch (e) {
        const out = `FAIL ${item} not started: ${e.message}\n`;
        process.stdout.write(out);
        done({ item, query, rep, code: 2, late: false, s: 0, out });
        return;
      }
    const env = {
      ...E,
      ...x.env,
      ...x[BROWSER],
      BROWSER,
      PAGE_QUERY: query,
      NODE_OPTIONS: `${E.NODE_OPTIONS || ''} --import ${new URL('page-q.mjs', import.meta.url)}`.trim(),
    };
    if (np) {
      delete env.PAGE_QUERY;
      env.NODE_OPTIONS = E.NODE_OPTIONS || '';
    }
    delete env.GITHUB_STEP_SUMMARY; // many tests; this script writes one summary
    if (E.GITHUB_STEP_SUMMARY && names.length === 1 && QUERIES.length * REPS === 1)
      env.GITHUB_STEP_SUMMARY = E.GITHUB_STEP_SUMMARY;
    const c = spawn(
      process.execPath,
      [...process.execArgv, ...(np ? np.flags : []), path.resolve(`tests/${x.f || item}.mjs`), ...(np ? np.args : [])],
      { env, cwd: np ? TMP : undefined, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = np ? np.line + '\n' : '',
      late = false;
    for (const s of [c.stdout, c.stderr]) {
      s.setEncoding('utf8');
      s.on('data', (d) => {
        out += d;
        process.stdout.write(d);
      });
    }
    const kill = () => {
      try {
        process.kill(-c.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      late = true;
      kill();
    }, x.t * 60000);
    c.on('exit', () => setTimeout(kill, 1000).unref()); // a browser left behind would keep the pipes open
    c.on('close', (code) => {
      clearTimeout(timer);
      fs.writeFileSync(log, out);
      done({ item, query, rep, code, late, s: (Date.now() - t0) / 1000, out });
    });
  });

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
// a run -> ok, the kernel seen, its checks (name -> OK/FAIL/MISS) and its numbers
const read = (r) => {
  const all = strip(r.out),
    at = all.lastIndexOf('=== SUMMARY ==='),
    sum = at < 0 ? all : all.slice(at),
    checks = new Map(),
    nums = new Map(),
    n = {};
  for (const l of sum.split('\n')) {
    const m = /^(linux |mac |os )?\s*(OK|ok|PASS|FAIL|not ok|MISS)\b[: ]+(.+)$/.exec(l);
    if (!m) continue;
    const k = ((m[1] || '') + m[3])
      .split(/ {2,}apk:/)[0]
      .replace(/\s*[(:|;].*$/, (t) => (/^\s*\([a-zA-Z][^)\d]*\)$/.test(t) ? t : ''))
      .replace(/\d+([.,]\d+)?/g, '#')
      .trim()
      .slice(0, 90);
    const i = (n[k] = (n[k] || 0) + 1);
    checks.set(k + (i > 1 ? ` (${i})` : ''), { PASS: 'OK', ok: 'OK', 'not ok': 'FAIL' }[m[2]] || m[2]);
  }
  for (const m of sum.matchAll(/^(extract|explore|edit|git|build|logs|python|sqlite|backup|script)\s+(\d+)\s+OK/gm))
    nums.set(m[1], +m[2]);
  let m;
  if ((m = /REALBENCH-CI .*\(total (\d+) ms/.exec(sum))) nums.set('total', +m[1]);
  for (const m of all.matchAll(/^(plain|install) run (\d+) s$/gm)) nums.set(`${m[1]} run, ms`, 1000 * m[2]);
  for (const k of ['out of the box', 'after apk add'])
    if ((m = new RegExp(`^${k}: COMPAT .*total (\\d+/\\d+)`, 'm').exec(sum))) checks.set(`total ${k}`, m[1]);
  if ((m = /^cts: \d+ cases: (.*)$/m.exec(sum))) checks.set('cts', m[1]);
  const engine = /^\[page-q\] engine (OK|FAIL) .*$/m.exec(all);
  return {
    ...r,
    out: undefined,
    ok: r.code === 0 && !r.late && !/^RESULT FAIL/m.test(sum) && !!engine && engine[1] === 'OK',
    engine: engine ? engine[0].slice(9) : 'no proof',
    checks,
    nums,
  };
};
const med = (a) => {
  const s = [...a].sort((x, y) => x - y),
    n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
};

const runs = [];
for (const item of names)
  for (let rep = 1; rep <= REPS; rep++)
    for (const q of rep % 2 ? QUERIES : [...QUERIES].reverse()) runs.push(read(await run(item, q, rep)));

const of = (item, q) => runs.filter((r) => r.item === item && r.query === q);
const word = (r) => (r.late ? 'TIMEOUT' : r.ok ? 'OK' : 'FAIL');
const L = [
  `=== SUMMARY ===`,
  `FULLCHECK [${BROWSER}] ${QUERIES.join(' | ')}; ${REPS} round(s) on one machine; result and seconds per round`,
];
for (const item of names)
  L.push(
    `${item}: ` +
      QUERIES.map(
        (q) =>
          `${q} ${of(item, q)
            .map((r) => `${word(r)} ${r.s.toFixed(0)} s`)
            .join(', ')}`,
      ).join(' | '),
  );
const engines = [...new Set(runs.map((r) => `${r.query}: ${r.engine}`))];
L.push('engines seen:', ...engines.map((e) => '  ' + e));
const diff = [];
for (const item of names)
  for (const q of QUERIES.slice(1)) {
    // a check changed when no round of one engine gives a result that a round of the other gave; mixed results are named as unstable
    const a = of(item, QUERIES[0]),
      b = of(item, q),
      keys = new Set([...a, ...b].flatMap((r) => [...r.checks.keys()]));
    for (const k of keys) {
      const va = [...new Set(a.map((r) => r.checks.get(k) || 'absent'))],
        vb = [...new Set(b.map((r) => r.checks.get(k) || 'absent'))];
      if (va.join() !== vb.join())
        diff.push(
          `  ${item} | ${k} | ${va.join('/')} -> ${vb.join('/')} (${q})${va.some((v) => vb.includes(v)) ? ' unstable' : ''}`,
        );
    }
  }
if (QUERIES.length > 1)
  L.push(
    diff.length ? 'checks that differ from the first query:' : 'checks that differ from the first query: none',
    ...diff.slice(0, 60),
    ...(diff.length > 60 ? [`  and ${diff.length - 60} more`] : []),
  );
for (const item of names) {
  const keys = [...new Set(of(item, QUERIES[0]).flatMap((r) => [...r.nums.keys()]))];
  if (!keys.length) continue;
  L.push(`${item}, ms, median of ${REPS} (smaller is better): ${QUERIES.join(' | ')}`);
  for (const k of keys) {
    const v = QUERIES.map((q) =>
      med(
        of(item, q)
          .map((r) => r.nums.get(k))
          .filter(Number.isFinite),
      ),
    );
    L.push(
      `  ${k}: ${v.map((x, i) => `${x}${i && v[0] ? ` (${x >= v[0] ? '+' : ''}${(100 * (x / v[0] - 1)).toFixed(0)}%)` : ''}`).join(' | ')}`,
    );
  }
}
const gate = E.GATE === 'ref' ? runs.filter((r) => r.query === QUERIES[0]) : runs,
  bad = gate.filter((r) => !r.ok);
const good = runs.filter((r) => r.ok).length;
L.push(
  `RESULT ${bad.length ? 'FAIL' : 'OK'} ${good} of ${runs.length} runs passed${E.GATE === 'ref' ? ' (only the first query decides)' : ''}`,
);
console.log('\n' + L.join('\n'));
fs.writeFileSync(path.join(LOGS, `summary-${names[0]}-${BROWSER}.txt`), L.join('\n') + '\n');
if (E.GITHUB_STEP_SUMMARY) fs.appendFileSync(E.GITHUB_STEP_SUMMARY, '```\n' + L.join('\n') + '\n```\n');
process.exit(bad.length ? 1 : 0);
