// PR #161
// Item M12 (measure only): why is the unkernel engine slower than InkSoC on b.py L1+L2 in Chromium (M6 gates: 33,1 s vs 25,8 s)?
// ONE job, Chromium (Playwright pinned like m6-gates), several runs one after the other on the same machine:
//   UK-1, IS-1, UK-2, IS-2 (default flags; the 2nd of each = noise), UK-NL and IS-NL (--js-flags=--no-liftoff: V8 compiles WebAssembly
//   with TurboFan only, so a gain means the default run was stuck in Liftoff code).
// Each run: tests/bench/m12/b-instr.py (b.py unchanged + one line per step: wall, guest CPU, wait, subprocess.run calls, forks, idle, iowait)
// then tests/bench/m12/io-micro.py (disk write/read/small files in ~, /tmp, /dev/shm; busybox loops; exec floor).
// unkernel: python3 = Alpine aarch64 (apk add --native, emulated), busybox = aarch64 too, so catalog WASM programs are NOT used by b.py;
// the page's inkwasi stats (window.__uk.inkwasi.programs) count WASM programs started during b.py to prove that (spawn count x M9 cost).
// Every number is [CI-Chromium]. No served file changes. Exit 1 only when UK-1 or IS-1 could not be measured.
// usage: node tests/m12-speed-gap.mjs   (repo root; needs tests/zpkgs.tar like m6-gates; ONLY=UK-1,IS-1 to pick runs)
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8127);
const BASE = 'http://localhost:8127/index.html';
const TAG = 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const NOLIFTOFF = ['--js-flags=--no-liftoff'];
const CONFIGS = [
  { id: 'UK-1', eng: 'uk', flags: [] }, { id: 'IS-1', eng: 'is', flags: [] },
  { id: 'UK-2', eng: 'uk', flags: [] }, { id: 'IS-2', eng: 'is', flags: [] },
  { id: 'UK-NL', eng: 'uk', flags: NOLIFTOFF }, { id: 'IS-NL', eng: 'is', flags: NOLIFTOFF },
].filter((c) => !process.env.ONLY || process.env.ONLY.split(',').includes(c.id));

const GROUP = { 'base: laco py': 'python compute', 'base: sha256 py': 'python compute', 'gerar log (py)': 'python compute', 'parse log (py)': 'python compute', 'regex log (py)': 'python compute',
  'base: 100x /bin/true': 'spawn', 'find -exec (spawns)': 'spawn', 'laco com pipes': 'spawn', 'find|sort|xargs cat': 'spawn',
  'criar arquivos': 'files', 'tar criar+extrair': 'files' };
const groupOf = (n) => GROUP[n] || 'busybox bulk (wc grep awk sed sort gzip)';

async function page(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-2500)); return null; } await p.waitForTimeout(250); } };
  const send = (t) => p.evaluate((t) => send(t), t);
  const t0 = Date.now();
  await p.goto(url);
  await p.evaluate(() => { if (!w) $('start').click(); });
  return { ctx, p, text, until, send, t0 };
}

// terminal text -> { steps: { 'name|L1': {wall,cpu,wait,runs,forks,idle,iow} }, order, hashes, totals, io: [...], sh: {...} }
function parse(s) {
  const o = { steps: {}, order: [], hashes: {}, totals: {}, io: [], sh: {} };
  for (const m of s.matchAll(/^M12\|([^|]+)\|(L\d)\|([\d.-]+)\|([\d.-]+)\|([\d.-]+)\|(-?\d+)\|(-?\d+)\|([\d.-]+)\|([\d.-]+)\s*$/gm)) {
    const k = m[1] + '|' + m[2];
    o.steps[k] = { name: m[1], lvl: m[2], wall: +m[3], cpu: +m[4], wait: +m[5], runs: +m[6], forks: +m[7], idle: +m[8], iow: +m[9] };
    if (!o.order.includes(m[1])) o.order.push(m[1]);
  }
  for (const m of s.matchAll(/^(L\d) => shell [\d.]+s \| python [\d.]+s \| total ([\d.]+)s/gm)) o.totals[m[1]] = +m[2];
  const i = s.lastIndexOf('etapa (segundos)');
  if (i >= 0) for (const ln of s.slice(i).split('\n').slice(1)) {
    const m = /^(.{22})((?:\s+(?:[\d.]+|-))+)\s+(\S+)\s*$/.exec(ln);
    if (!m) break;
    o.hashes[m[1].trim()] = m[3];
  }
  for (const m of s.matchAll(/^M12IO\|([^|]*)\|([^|]*)\|([\d.]+)\|([\d.]+)\|([\d.]+)\|([\d.]+)\s*$/gm)) o.io.push({ dir: m[1], fs: m[2], w: +m[3], fsync: +m[4], r: +m[5], small: +m[6] });
  for (const m of s.matchAll(/^M12SH\|([^|]+)\|([\d.]+)\s*$/gm)) o.sh[m[1]] = +m[2];
  return o;
}

const BCMD = (bin, instr, bpy) => `cd /tmp && SCALES=0.05,0.25 BUDGET=1500 python3 ${instr} ${bpy}; echo bX-rc=$?\r`;

async function runCfg(c) {
  const R = { id: c.id, eng: c.eng, flags: c.flags };
  const browser = await chromium.launch({ args: c.flags });
  R.ver = browser.version();
  try {
    let t;
    if (c.eng === 'uk') {
      t = await page(browser, BASE + '?engine=unkernel');
      const ok = await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000);
      R.boot = ok ? Date.now() - t.t0 : -1;
      if (!ok) throw new Error('no prompt');
      const ready = await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
      if (!ready || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
      await t.p.evaluate(async () => {
        const f = async (u, n) => new File([await (await fetch(u)).blob()], n);
        addMount({ root: '/mnt/cat', dir: null, files: new Map(), list: '', ro: true,
          src: [{ path: 'cat/b.py', file: await f('/tests/bench/b-compare/b.py', 'b.py') }, { path: 'cat/b-instr.py', file: await f('/tests/bench/m12/b-instr.py', 'b-instr.py') },
            { path: 'cat/io-micro.py', file: await f('/tests/bench/m12/io-micro.py', 'io-micro.py') }] });
      });
      await t.p.waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/cat'), null, { timeout: 30000 });
      await t.send('apk add --native python3 2>&1 | tail -n 1; python3 -c "import os,sys; print(\'py-ok\', os.uname().machine, sys.version.split()[0])"; echo apk-done\r');
      if (!(await t.until(/py-ok aarch64[\s\S]*apk-done\s*\n/, 300000))) throw new Error('apk add --native python3');
      R.b = '/mnt/cat/b.py'; R.i = '/mnt/cat/b-instr.py'; R.io = '/mnt/cat/io-micro.py';
    } else {
      t = await page(browser, BASE + '?engine=x86');
      if (!(await t.until(/New UNIX username/, 120000))) throw new Error('InkSoC did not start');
      R.boot = Date.now() - t.t0;
      await t.send('tester\r'); await t.until(/New password/, 30000);
      await t.send('pw1\r'); await t.until(/Retype/, 30000);
      await t.send('pw1\r');
      if (!(await t.until(/tester@inksoc/, 60000))) throw new Error('InkSoC shell');
      for (const [name, url] of [['zpkgs.tar', '/tests/zpkgs.tar'], ['b.py', '/tests/bench/b-compare/b.py'], ['b-instr.py', '/tests/bench/m12/b-instr.py'], ['io-micro.py', '/tests/bench/m12/io-micro.py']])
        await t.p.evaluate(async ([n, u]) => { const d = await (await fetch(u)).arrayBuffer(); w.postMessage({ type: 'put', name: n, data: d }, [d]); }, [name, url]);
      await t.p.waitForTimeout(1000);
      await t.send('sudo tar -xf ~/zpkgs.tar -C /; echo tar-done\r');
      await t.until(/Password/, 30000).then((s) => s && t.send('pw1\r'));
      if (!(await t.until(/tar-done\s*\n/, 180000))) throw new Error('x86 python3');
      R.b = '~/b.py'; R.i = '~/b-instr.py'; R.io = '~/io-micro.py';
    }
    // WASM programs started by the page's inkwasi during b.py (unkernel only): the counter before/after + when it changed
    const progs = () => t.p.evaluate(() => (window.__uk && window.__uk.inkwasi ? window.__uk.inkwasi.programs : -1)).catch(() => -1);
    const p0 = c.eng === 'uk' ? await progs() : -1, tb = Date.now(), changes = []; let lastP = p0;
    const timer = c.eng === 'uk' ? setInterval(async () => { const n = await progs(); if (n !== lastP) { changes.push([Date.now() - tb, n]); lastP = n; } }, 300) : null;
    await t.p.evaluate(() => term.clear());
    await t.send(BCMD('', R.i, R.b).replace('bX', 'bM'));
    const s = await t.until(/bM-rc=\d+\s*\n/, 40 * 60000);
    if (timer) clearInterval(timer);
    if (!s) throw new Error('b.py timeout');
    R.p = parse(s);
    R.wasmProgs = c.eng === 'uk' ? (await progs()) - p0 : null; R.progChanges = changes;
    if (!R.p.totals.L2) say('---- b.py gave no L2 ----\n' + s.slice(-2500));
    await t.p.evaluate(() => term.clear());
    await t.send(`python3 ${R.io}\r`);
    const s2 = await t.until(/M12-io-done\s*\n/, 10 * 60000);
    if (s2) { const q = parse(s2); R.p.io = q.io; R.p.sh = q.sh; }
    say(`[${TAG}] ${c.id} ${R.ver} flags=${c.flags.join(' ') || '-'} L1 ${R.p.totals.L1} L2 ${R.p.totals.L2} wasmProgs ${R.wasmProgs} boot ${R.boot} ms`);
    await t.ctx.close();
  } catch (e) { say('ERROR ' + c.id + ' ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
  await browser.close().catch(() => {});
  return R;
}

const runs = [];
for (const c of CONFIGS) runs.push(await runCfg(c));
const by = (id) => runs.find((r) => r.id === id && r.p && r.p.totals.L2);
const tot = (r) => r ? (r.p.totals.L1 || 0) + (r.p.totals.L2 || 0) : NaN;
const f1 = (x) => Number.isFinite(x) ? x.toFixed(1) : '-';
const f2 = (x) => Number.isFinite(x) ? x.toFixed(2) : '-';

const md = [`### M12 speed gap: unkernel vs InkSoC, b.py L1+L2 [${TAG} ${runs.find((r) => r.ver)?.ver || '?'}], one job, one machine`, ''];
md.push('| run | flags | b.py L1 s | L2 s | L1+L2 s | WASM catalog programs started | boot ms | error |', '|---|---|---|---|---|---|---|---|');
for (const r of runs) md.push(`| ${r.id} | ${r.flags.join(' ') || 'default'} | ${r.p?.totals.L1 ?? '-'} | ${r.p?.totals.L2 ?? '-'} | ${f1(tot(r.p ? r : null))} | ${r.wasmProgs ?? 'n/a'} ${r.progChanges?.length ? JSON.stringify(r.progChanges.slice(0, 6)) : ''} | ${r.boot ?? '-'} | ${r.err || ''} |`);
const avg = (ids, f) => { const v = ids.map(by).filter(Boolean).map(f); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
const UKd = avg(['UK-1', 'UK-2'], tot), ISd = avg(['IS-1', 'IS-2'], tot), UKn = tot(by('UK-NL')), ISn = tot(by('IS-NL'));
md.push('', `Default flags, mean of 2 runs: unkernel ${f1(UKd)} s, InkSoC ${f1(ISd)} s (**${f1((UKd / ISd - 1) * 100)}%**; noise unkernel ${f1(tot(by('UK-1')))}/${f1(tot(by('UK-2')))}, InkSoC ${f1(tot(by('IS-1')))}/${f1(tot(by('IS-2')))}).`);
md.push(`\`--js-flags=--no-liftoff\` (TurboFan only): unkernel ${f1(UKn)} s (${f1((UKn / UKd - 1) * 100)}% vs default), InkSoC ${f1(ISn)} s (${f1((ISn / ISd - 1) * 100)}% vs default). A big gain = the default run lives in Liftoff code; a loss = TurboFan compile cost beats the gain.`);

// ---- per-step table (L1+L2 summed), hashes ----
const uk = (id) => by(id)?.p, is = (id) => by(id)?.p;
const U1 = uk('UK-1'), I1 = is('IS-1');
const names = (U1 || I1) ? (U1 || I1).order : [];
const stepSum = (r, n, key = 'wall') => r ? ['L1', 'L2'].reduce((a, l) => a + (r.steps[n + '|' + l] ? r.steps[n + '|' + l][key] : 0), 0) : NaN;
const mean2 = (a, b) => { const v = [a, b].filter(Number.isFinite); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : NaN; };
const U2 = uk('UK-2'), I2 = is('IS-2');
const rows = names.filter((n) => ['L1', 'L2'].some((l) => (U1 || I1).steps[n + '|' + l])).map((n) => {
  const u = mean2(stepSum(U1, n), stepSum(U2, n)), i = mean2(stepSum(I1, n), stepSum(I2, n));
  return { n, u, i, d: u - i, g: groupOf(n), hu: U1?.hashes[n], hi: I1?.hashes[n] };
});
const gapTot = rows.reduce((a, r) => a + (r.d || 0), 0);
md.push('', `#### Per step, L1+L2 summed, mean of 2 runs per engine [${TAG}] (hash = b.py's output hash of the last level; "=" equal, else unkernel/InkSoC)`, '', '| step | group | InkSoC s | unkernel s | diff s | share of the gap | ratio | hash |', '|---|---|---|---|---|---|---|---|');
for (const r of rows) md.push(`| ${r.n} | ${r.g} | ${f2(r.i)} | ${f2(r.u)} | ${r.d >= 0 ? '+' : ''}${f2(r.d)} | ${f1(r.d / gapTot * 100)}% | ${f2(r.u / r.i)}x | ${r.hu === r.hi ? '=' : r.hu + '/' + r.hi} |`);
md.push(`| **total (steps)** | | ${f2(rows.reduce((a, r) => a + r.i, 0))} | ${f2(rows.reduce((a, r) => a + r.u, 0))} | ${f2(gapTot)} | 100% | | |`);
const gs = {};
for (const r of rows) { const g = gs[r.g] || (gs[r.g] = { u: 0, i: 0 }); g.u += r.u; g.i += r.i; }
md.push('', `#### Gap by group [${TAG}]`, '', '| group | InkSoC s | unkernel s | diff s | share of the gap |', '|---|---|---|---|---|');
for (const [g, v] of Object.entries(gs)) md.push(`| ${g} | ${f2(v.i)} | ${f2(v.u)} | ${v.u - v.i >= 0 ? '+' : ''}${f2(v.u - v.i)} | ${f1((v.u - v.i) / gapTot * 100)}% |`);
const l0 = names.filter((n) => (U1 || I1).steps[n + '|L0']);
md.push('', 'L0 steps (not in the gate): ' + l0.map((n) => `${n}: InkSoC ${f2(I1?.steps[n + '|L0']?.wall)} s, unkernel ${f2(U1?.steps[n + '|L0']?.wall)} s`).join('; '));

// ---- guest view: CPU vs wait, spawns ----
md.push('', `#### Guest view per step, L1+L2 summed, run 1 [${TAG}]: wall = cpu (guest user+sys of python and its children) + wait (I/O, pipes, scheduler, host latency); forks = /proc/stat processes delta (-1 = no /proc/stat); subprocess.run calls`, '',
  '| step | InkSoC wall | cpu | wait | forks | runs | idle s | iowait s | unkernel wall | cpu | wait | forks | runs | idle s | iowait s |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
const tt = { i: { wall: 0, cpu: 0, wait: 0, forks: 0 }, u: { wall: 0, cpu: 0, wait: 0, forks: 0 } };
for (const r of rows) {
  const c = (x, key) => stepSum(x, r.n, key);
  for (const [k, x] of [['i', I1], ['u', U1]]) for (const key of ['wall', 'cpu', 'wait', 'forks']) if (x) tt[k][key] += c(x, key);
  md.push(`| ${r.n} | ${f2(c(I1, 'wall'))} | ${f2(c(I1, 'cpu'))} | ${f2(c(I1, 'wait'))} | ${c(I1, 'forks')} | ${c(I1, 'runs')} | ${f1(c(I1, 'idle'))} | ${f1(c(I1, 'iow'))} | ${f2(c(U1, 'wall'))} | ${f2(c(U1, 'cpu'))} | ${f2(c(U1, 'wait'))} | ${c(U1, 'forks')} | ${c(U1, 'runs')} | ${f1(c(U1, 'idle'))} | ${f1(c(U1, 'iow'))} |`);
}
md.push(`| **total** | ${f2(tt.i.wall)} | ${f2(tt.i.cpu)} | ${f2(tt.i.wait)} | ${tt.i.forks} | | | | ${f2(tt.u.wall)} | ${f2(tt.u.cpu)} | ${f2(tt.u.wait)} | ${tt.u.forks} | | | |`);

// ---- micro: exec floor, shell/busybox, disk ----
md.push('', `#### Guest micro-benchmarks, run 1 [${TAG}]`, '', '| test | InkSoC | unkernel | unkernel/InkSoC |', '|---|---|---|---|');
const shNames = new Set([...Object.keys(I1?.sh || {}), ...Object.keys(U1?.sh || {})]);
for (const n of shNames) md.push(`| busybox: ${n} (s) | ${f2(I1?.sh?.[n])} | ${f2(U1?.sh?.[n])} | ${f2(U1?.sh?.[n] / I1?.sh?.[n])}x |`);
const ioDirs = new Set([...(I1?.io || []).map((x) => x.dir), ...(U1?.io || []).map((x) => x.dir)]);
for (const d of ioDirs) {
  const a = (I1?.io || []).find((x) => x.dir === d), b = (U1?.io || []).find((x) => x.dir === d);
  for (const [lbl, k, unit] of [['write 16 MB', 'w', 'MB/s'], ['fsync', 'fsync', 's'], ['read 16 MB (cache dropped if allowed)', 'r', 'MB/s'], ['300 small files write+read', 'small', 'files/s']])
    md.push(`| ${d} ${lbl} (${unit}) [fs ${a?.fs ?? '-'} / ${b?.fs ?? '-'}] | ${f1(a?.[k])} | ${f1(b?.[k])} | ${f2(b?.[k] / a?.[k])}x |`);
}
const sp = (r) => r?.sh?.['200x /bin/true'] / 200 * 1000;
const spU = sp(U1), spI = sp(I1), forksI = tt.i.forks > 0 ? tt.i.forks : rows.reduce((a, r) => a + stepSum(I1, r.n, 'runs'), 0);
md.push('', `Exec floor: /bin/true from sh = ${f1(spI)} ms (InkSoC), ${f1(spU)} ms (unkernel) per spawn. [ESTIMADO] if every fork of the L1+L2 run (${forksI}) pays that difference: ${f1(forksI * (spU - spI) / 1000)} s of the ${f1(gapTot)} s gap. WASM catalog programs started by b.py on unkernel: ${runs.filter((r) => r.eng === 'uk').map((r) => r.id + '=' + r.wasmProgs).join(', ')} (x ~110 ms python / ~15-27 ms floor from M9 = ${f1((runs.find((r) => r.eng === 'uk')?.wasmProgs || 0) * 0.027)}-${f1((runs.find((r) => r.eng === 'uk')?.wasmProgs || 0) * 0.11)} s).`);
md.push('', `All numbers [${TAG}]; the guest CPU split is the guest's own clock (emulated), indicative. Proposal only: see ROADMAP M12.`);
const out = md.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close();
process.exit(by('UK-1') && by('IS-1') ? 0 : 1);
