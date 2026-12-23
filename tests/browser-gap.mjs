// CHROMIUM-GAP (ROADMAP plan 3a): how far each browser is from native Linux, on ONE machine. realbench runs natively and in
// every browser, in turns, ROUNDS times, each time in a new browser with a new disk. The copy of realbench that runs here
// also says how many processes the kernel made in each step (/proc/stat), and ?wasiprof=2 (uk-measure.js) splits the time.
// It only measures: it is red when a run is incomplete, never because of a slow number.
// usage: LUA_TGZ=lua-5.4.6.tar.gz [ROUNDS=5] [NATIVE='sh -c "..."'] BROWSERS='name=type:playwright/index.mjs ...' node tests/browser-gap.mjs
//   type = webkit or chromium; webkit+plain, chromium+plain = the site without its cross-origin isolation headers, as most tests
//   serve it: the page then uses the slow way to run programs (service worker instead of SharedArrayBuffer).
//   NATIVE = a command that runs $RB with $LUA_TGZ on this machine; without it there is no "x native".
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const STEPS = ['extract', 'explore', 'edit', 'git', 'build', 'logs', 'python', 'sqlite', 'backup', 'script'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const ROUNDS = +(process.env.ROUNDS || 5);
const LUA = process.env.LUA_TGZ;
const QUERY = process.env.QUERY || '';
const root = process.cwd();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gap-'));

// realbench plus a counter of new processes per step. The counter itself uses only what the shell has built in.
const RB = path.join(work, 'realbench');
const COUNT = `count() { while read -r k v; do [ "$k" = processes ] && { made=$v; return; }; done < /proc/stat; }\n`;
const source = fs.readFileSync(path.join(root, 'overlay/usr/local/bin/realbench'), 'utf8');
const counted = source
  .replace('step() {\n', `${COUNT}step() {\n`)
  .replace(
    '  s=$(now); out=$($fn 2>&1); e=$(now);',
    '  s=$(now); count; made0=$made; out=$($fn 2>&1); count; e=$(now); echo "made $nm $((made - made0))";',
  );
if (counted.split('made0').length !== 3) throw new Error('realbench changed: the counter does not fit any more');
fs.writeFileSync(RB, counted);

const ISOLATED = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'cross-origin',
}; // as https://hub.inkdos.workers.dev sends them
const serve = (more) => (req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile())
    return void res.writeHead(404).end();
  const size = fs.statSync(file).size;
  const head = {
    ...more,
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  };
  if (file.endsWith('.wasm')) head['content-type'] = 'application/wasm';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!range) {
    res.writeHead(200, { ...head, 'content-length': size });
    return void fs.createReadStream(file).pipe(res);
  }
  const start = range[1] ? +range[1] : size - +range[2];
  const end = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
  res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
  fs.createReadStream(file, { start, end }).pipe(res);
};
const servers = [http.createServer(serve(ISOLATED)).listen(8141), http.createServer(serve({})).listen(8142)];

/** realbench's text as numbers: { ok, step: { ms, made, split } }. */
function read(text) {
  const last = /^REALBENCH v\d+ \S+ (.*?) total=(\d+) ok=(\d+)\/(\d+)/m.exec(text);
  if (!last) return null;
  const out = { ok: last[3] === last[4], total: +last[2] };
  for (const pair of last[1].trim().split(/\s+/)) {
    const [name, ms] = pair.split('=');
    const made = new RegExp(`^made ${name} (\\d+)`, 'm').exec(text);
    // STEPPROF row: wall no-program | shells time | programs start compile calls:wait compute end
    const split = new RegExp(
      `^${name} (\\d+) (-?\\d+) \\| (\\d+) (\\d+) \\| (\\d+) (-?\\d+) (\\d+) (\\d+):(\\d+) (\\d+) (-?\\d+)`,
      'm',
    ).exec(text);
    out[name] = { ms: parseFloat(ms), made: made ? +made[1] : NaN, split: split ? split.slice(1).map(Number) : null };
  }
  return out;
}

async function inBrowser(kind, plain, playwright) {
  const { [kind]: type } = await import(playwright);
  const browser = await type.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const screen = () =>
      page.evaluate(() => {
        const b = term.buffer.active;
        let s = '';
        for (let i = 0; i < b.length; i++)
          s +=
            (i && !b.getLine(i).isWrapped ? '\n' : '') + b.getLine(i).translateToString(!b.getLine(i + 1)?.isWrapped);
        return s;
      });
    let n = 0;
    const run = async (cmd, ms) => {
      const end = `END${++n}-2`;
      const t0 = Date.now();
      await page.evaluate((t) => send(t), `${cmd}; echo END${n}-$((1+1))\r`);
      for (;;) {
        const s = await screen();
        if (s.includes(end)) return s;
        if (Date.now() - t0 > ms) throw new Error(`no end after ${ms / 1000} s: ${s.trim().slice(-400)}`);
        await page.waitForTimeout(1000);
      }
    };
    await page.goto(`http://localhost:${plain ? 8142 : 8141}/index.html?engine=unkernel&wasiprof=2${QUERY}`);
    await page.evaluate(() => void (w || $('start').click()));
    await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
    await page.waitForFunction(() => window.__uk?.wasi === 'ready', null, { timeout: 120000 });
    if ((await page.evaluate(() => self.crossOriginIsolated)) === !!plain)
      throw new Error('the page is on the other path');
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
    await run(
      `while [ "$(cat /tmp/lua.tgz /tmp/rb 2>/dev/null | wc -c)" != ${fs.statSync(LUA).size + fs.statSync(RB).size} ]; do sleep 1; done; clear`,
      60000,
    );
    let text = await run('REALBENCH_TGZ=/tmp/lua.tgz sh /tmp/rb', 1200000);
    for (let i = 0; i < 20 && !/^=== END ===/m.test(text); i++) {
      await page.waitForTimeout(500); // the split is printed a moment after realbench ends
      text = await screen();
    }
    const result = read(text);
    if (!result) throw new Error('no REALBENCH line: ' + text.trim().slice(-600));
    result.version = browser.version();
    result.calls = /^ {2}all steps: .*/m.exec(text)?.[0].trim();
    if (!result.ok || process.env.DEBUG) console.log(text.trim());
    return result;
  } finally {
    await browser.close().catch(() => {});
  }
}

const places = (process.env.BROWSERS || 'chromium=chromium:playwright')
  .split(/\s+/)
  .map((x) => /^([^=]+)=(webkit|chromium)(\+plain)?:(.+)$/.exec(x).slice(1));
const runs = { native: [] };
let failed = 0;
for (let round = 1; round <= ROUNDS; round++) {
  if (process.env.NATIVE) {
    const r = read(
      execSync(process.env.NATIVE, {
        env: { ...process.env, RB },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
      }),
    );
    if (r?.ok) runs.native.push(r);
    else failed++;
  }
  // the order turns too, so that no browser always runs right after the native run
  const order = places.map((_, i) => places[(i + round - 1) % places.length]);
  for (const [name, kind, plain, playwright] of order) {
    try {
      const r = await inBrowser(kind, plain, playwright);
      (runs[name] ||= []).push(r);
      if (!r.ok) failed++;
      console.log(
        `round ${round} ${name} ${r.version}: ${r.total} ms, ${STEPS.map((s) => `${s} ${r[s]?.ms}`).join(', ')}`,
      );
    } catch (e) {
      failed++;
      console.log(`round ${round} ${name}: ERROR ${String(e.message || e).slice(0, 700)}`);
    }
  }
}

const median = (list) => {
  const v = list.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : NaN;
};
const at = (name, f) => median((runs[name] || []).map(f));
const names = places.map((x) => x[0]);
const rows = [
  `| step | processes: native, page | native ms | ${names.map((n) => `${n} ms (x native)`).join(' | ')} |`,
  `|---|---|---|${names.map(() => '---').join('|')}|`,
];
for (const s of [...STEPS, 'total']) {
  const ms = (r) => (s === 'total' ? r.total : r[s].ms);
  const made = (r) => (s === 'total' ? STEPS.reduce((t, k) => t + r[k].made, 0) : r[s].made);
  const native = at('native', ms);
  const cells = names.map((n) => `${Math.round(at(n, ms))} (${(at(n, ms) / native).toFixed(1)})`);
  rows.push(`| ${s} | ${at('native', made)}, ${at(names[0], made)} | ${native} | ${cells.join(' | ')} |`);
}
const WHAT = [
  'wall',
  'no program alive',
  'shells',
  'shells ms',
  'programs',
  'start',
  'compile',
  'calls',
  'waiting on calls',
  'compute',
  'end',
];
const split = [`| step | browser | ${WHAT.join(' | ')} |`, `|---|---|${WHAT.map(() => '---').join('|')}|`];
for (const s of STEPS)
  for (const n of names)
    split.push(
      `| ${s} | ${n} | ${WHAT.map((_, i) => Math.round(at(n, (r) => r[s]?.split?.[i] ?? NaN))).join(' | ')} |`,
    );
const spread = ['native', ...names].map((n) => `${n}: ${(runs[n] || []).map((r) => r.total).join(', ')}`);
const text = [
  '=== SUMMARY ===',
  `BROWSER-GAP: ${failed ? `FAIL, ${failed} runs incomplete` : 'OK'}; ${os.cpus()[0].model}, ${os.cpus().length} CPUs`,
  `medians of ${ROUNDS} rounds, ms, smaller is better`,
  names.map((n) => `${n} = ${runs[n]?.[0]?.version}`).join('; '),
  '',
  ...rows,
  '',
  'Where the time goes (?wasiprof=2; programs in a pipe overlap, so the parts can add up to more than the wall time):',
  '',
  ...split,
  '',
  'Totals of every round:',
  ...spread,
  '',
  ...names.map((n) => `${n} calls: ${runs[n]?.at(-1)?.calls}`),
].join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
for (const x of servers) x.close();
fs.rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
