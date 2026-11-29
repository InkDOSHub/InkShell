// PR M15
// Item M15: use the WebAssembly catalog text tools on the unkernel engine instead of the emulated aarch64 busybox, only where faster.
// ONE job, Chromium (Playwright pinned like m6-gates), one machine, runs in sequence (b.py L1+L2 as M12, per-step time and output hash):
//   UK-BB  unkernel, busybox only (as M12)            IS-1  InkSoC (x86, as M12)
//   UK-CAT unkernel + catalog tools first in PATH (apk add gzip grep sed coreutils hashtools onetrue-awk findutils tar), then the per-tool
//          micro-benchmark tests/bench/m15/tools-micro.py (busybox applet vs catalog program, big input and 30 tiny spawns)
//   UK-SEL unkernel + only the tools where the micro says WebAssembly wins (big case < 0.85x busybox, the tiny x30 case not slower than 1.6x)
//   UK-CAT2 = noise of UK-CAT.   Every number is [CI-Chromium]. Exit 1 only when UK-BB or IS-1 could not be measured.
// usage: node tests/m15-wasm-text-tools.mjs   (repo root; needs tests/zpkgs.tar like m6-gates; ONLY=UK-BB,IS-1 to pick runs; SEL=gzip,sed forces UK-SEL)
import { chromium, webkit } from 'playwright';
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
}).listen(8115);
const BASE = 'http://localhost:8115/index.html';
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const CORE = 'cut tr uniq paste join comm fold nl expand unexpand od seq shuf split csplit fmt pr numfmt factor tsort base64 base32 basenc coreutils';
// round 2: explicit sets (round 1: WebAssembly wins only on big file input with few spawns; pipes/tiny input lose 14-70x)
// round 4: the real default (lazy gzip + grep + sort stubs of inksoc-uk-setup) against busybox-only and InkSoC
const CONFIGS = [
  { id: 'UK-BB', eng: 'uk', nolazy: true, set: '-' }, { id: 'IS-1', eng: 'is' },
  { id: 'UK-LAZY', eng: 'uk', lazy: true, set: 'default (lazy gzip grep sort)' }, { id: 'UK-LAZY2', eng: 'uk', lazy: true, set: 'default (lazy gzip grep sort)' },
  { id: 'UK-BB2', eng: 'uk', nolazy: true, set: '-' }, { id: 'IS-2', eng: 'is' },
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
  const R = { id: c.id, eng: c.eng, flags: [], set: c.set };
  const browser = await (WK ? webkit : chromium).launch({ args: c.flags });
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
            { path: 'cat/tools-micro.py', file: await f('/tests/bench/m15/tools-micro.py', 'tools-micro.py') }] });
      });
      await t.p.waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/cat'), null, { timeout: 30000 });
      await t.send('apk add --native python3 2>&1 | tail -n 1; python3 -c "import os,sys; print(\'py-ok\', os.uname().machine, sys.version.split()[0])"; echo apk-done\r');
      if (!(await t.until(/py-ok aarch64[\s\S]*apk-done\s*\n/, 300000))) throw new Error('apk add --native python3');
      if (c.pk || c.lazy || c.nolazy) {
        // /usr/local/bin can not be edited from the test shell: names kept on busybox are shadowed by links in ~/sh, first in PATH
        const shadow = (names) => `mkdir -p ~/sh; for n in ${names}; do ln -sf /bin/busybox ~/sh/$n; done; export PATH=$HOME/sh:$PATH; `;
        await t.send((c.pk ? `apk add ${c.pk} 2>&1 | tail -n 2; ` : '') + (c.nolazy ? shadow('gzip gunzip zcat grep egrep fgrep sort') : '') + (c.rm ? shadow(c.rm) : '')
          + `cd /tmp; id -u; for x in gzip grep sort wc sed awk; do command -v $x; done | tr '\\n' ' '; echo; /bin/busybox grep -c M15-lazy /usr/local/bin/grep; echo; echo cat-$((1+1))\r`);
        const o = await t.until(/^cat-2\s*$/m, 600000);
        if (!o) throw new Error('apk add catalog');
        say(`[${TAG}] ${c.id} set: ${c.set}\n` + o.split('\n').slice(-12).join('\n'));
      }
      R.b = '/mnt/cat/b.py'; R.i = '/mnt/cat/b-instr.py'; R.io = '/mnt/cat/tools-micro.py';
    } else {
      t = await page(browser, BASE + '?engine=x86');
      if (!(await t.until(/New UNIX username/, 120000))) throw new Error('InkSoC did not start');
      R.boot = Date.now() - t.t0;
      await t.send('tester\r'); await t.until(/New password/, 30000);
      await t.send('pw1\r'); await t.until(/Retype/, 30000);
      await t.send('pw1\r');
      if (!(await t.until(/tester@inksoc/, 60000))) throw new Error('InkSoC shell');
      for (const [name, url] of [['zpkgs.tar', '/tests/zpkgs.tar'], ['b.py', '/tests/bench/b-compare/b.py'], ['b-instr.py', '/tests/bench/m12/b-instr.py'], ['dummy', '/tests/bench/m15/tools-micro.py']])
        await t.p.evaluate(async ([n, u]) => { const d = await (await fetch(u)).arrayBuffer(); w.postMessage({ type: 'put', name: n, data: d }, [d]); }, [name, url]);
      await t.p.waitForTimeout(1000);
      await t.send('sudo tar -xf ~/zpkgs.tar -C /; echo tar-done\r');
      await t.until(/Password/, 30000).then((s) => s && t.send('pw1\r'));
      if (!(await t.until(/tar-done\s*\n/, 180000))) throw new Error('x86 python3');
      R.b = '~/b.py'; R.i = '~/b-instr.py'; R.io = '';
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
    if (c.eng === 'uk') { await t.send('ls -la /run/inksoc-lazy /var/lib/inksoc-wasm 2>&1 | tail -n 12; tail -n 5 /run/inksoc-lazy/log; echo diag-$((1+1))\r'); const dg = await t.until(/^diag-2\s*$/m, 30000); if (dg) say(`[${TAG}] ${c.id} lazy diag:\n` + dg.split('\n').slice(-16).join('\n')); }
    if (!R.p.totals.L2) say('---- b.py gave no L2 ----\n' + s.slice(-2500));
    await t.p.evaluate(() => term.clear());
    say(`[${TAG}] ${c.id} ${R.ver} L1 ${R.p.totals.L1} L2 ${R.p.totals.L2} wasmProgs ${R.wasmProgs} boot ${R.boot} ms`);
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
const ver = runs.find((r) => r.ver)?.ver || '?';
const md = [`### M15 WebAssembly text tools on unkernel: b.py L1+L2 [${TAG} ${ver}], one job, one machine`, ''];
md.push('| run | catalog tools used | L1 s | L2 s | L1+L2 s | WASM programs started | boot ms | error |', '|---|---|---|---|---|---|---|---|');
for (const r of runs) md.push(`| ${r.id} | ${r.set || '-'} | ${r.p?.totals.L1 ?? '-'} | ${r.p?.totals.L2 ?? '-'} | ${f1(tot(r.p ? r : null))} | ${r.wasmProgs ?? 'n/a'} | ${r.boot ?? '-'} | ${r.err || ''} |`);
const GR = [['IS', ['IS-1', 'IS-2']], ['UK-BB', ['UK-BB', 'UK-BB2']], ['UK-LAZY', ['UK-LAZY', 'UK-LAZY2']]];
const avg = (ids) => { const v = ids.map(by).filter(Boolean).map(tot); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
const T = Object.fromEntries(GR.map(([k, ids]) => [k, avg(ids)]));
md.push('', `Means L1+L2 [${TAG}]: ` + GR.map(([k]) => `${k} ${f1(T[k])} s (${f1((T[k] / T.IS - 1) * 100)}% vs InkSoC, ${f1((T[k] / T['UK-BB'] - 1) * 100)}% vs busybox)`).join('; ') + '.');
const stepSum = (r, n) => r ? ['L1', 'L2'].reduce((a, l) => a + (r.p.steps[n + '|' + l] ? r.p.steps[n + '|' + l].wall : 0), 0) : NaN;
const m2 = (ids, n) => { const v = ids.map(by).filter(Boolean).map((r) => stepSum(r, n)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
const first = by('UK-BB') || by('IS-1');
const names = first ? first.p.order : [];
const hx = (id, n) => { const a = by(id)?.p.hashes[n], b = by('IS-1')?.p.hashes[n]; return a === undefined ? '-' : a === b ? '=' : a + '/' + b; };
md.push('', `#### Per step, L1+L2 summed, seconds [${TAG}]; last column = hashes equal to InkSoC in every unkernel run`, '', '| step | ' + GR.map(([k]) => k).join(' | ') + ' | hash |', '|---|' + GR.map(() => '---|').join('') + '---|');
for (const n of names) md.push(`| ${n} | ` + GR.map(([, ids]) => f2(m2(ids, n))).join(' | ') + ` | ${['UK-BB', 'UK-LAZY', 'UK-LAZY2'].map((id) => hx(id, n)).filter((x) => x !== '-').every((x) => x === '=') ? '=' : ['UK-BB', 'UK-LAZY', 'UK-LAZY2'].map((id) => hx(id, n)).join(' ')} |`);
md.push('', `All numbers [${TAG}]. Acceptance (ROADMAP M15): default (UK-LAZY) <= InkSoC in Chromium, hash equal; else no merge.`);
const out = md.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close();
process.exit(by('UK-BB') && by('IS-1') ? 0 : 1);
