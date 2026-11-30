// Item M6, the owner's gates before unkernel may be the page's default engine (CI only, ONE job, same runner, in sequence):
//  0. fallback (owner 29/11: InkSoC never opens by itself): ?ukfail=1 says so and opens Settings at the 'Start InkSoC' button,
//     the button opens InkSoC; ?engine=inksoc opens InkSoC
//  1. boot: page load -> shell prompt on unkernel <= 3 s
//  2. b.py L1 + L2 (SCALES=0.05,0.25) on unkernel vs InkSoC: the same output hashes, total time unkernel <= InkSoC
//  3. browser memory: peak RSS (sum of the Chromium processes, sampled from /proc by ps) during the b.py run <= 700 MB
//  + noise: L1 once more on unkernel only.
// python3: unkernel = Alpine 3.24's aarch64 python3 (apk add --native python3, through the Hub Wisp relay; the WebAssembly
// python3 has no os.uname, which b.py calls first: round 3); b.py itself from /mnt/cat;
// InkSoC = Alpine 3.21's x86 python3 (tests/zpkgs.tar, as b-compare: b.py needs subprocess pipes).
// BROWSER=webkit runs the same gates in WebKit (Playwright 1.65.1: WebKit with JSPI + memory64). Every number is [CI-Chromium] or [CI-WebKit]. Exit 1 only when a measure could not be taken; the verdict is printed + in the summary.
// usage: node tests/m6-gates.mjs   (repo root; needs tests/zpkgs.tar)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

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

let broken = 0;
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
// RSS of every Chromium process of this runner (KB -> MB); sampled every 500 ms while `on`
const rssMb = () => { try { return execSync('ps -eo rss=,args=', { encoding: 'utf8' }).split('\n').filter((l) => /chrom|headless_shell|webkit|MiniBrowser/i.test(l) && !/\bnode\b/.test(l)).reduce((a, l) => a + (parseInt(l, 10) || 0), 0) / 1024; } catch (e) { return 0; } };
// PSS (shared pages split between the processes; RSS counts them once per process): reported next to RSS, not a gate
const pssMb = () => { try { let kb = 0; for (const l of execSync('ps -eo pid=,args=', { encoding: 'utf8' }).split('\n')) { if (!/chrom|headless_shell|webkit|MiniBrowser/i.test(l) || /\bnode\b/.test(l)) continue; try { kb += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + parseInt(l, 10) + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) {} } return kb / 1024; } catch (e) { return 0; } };
function sampler() { let peak = 0, pss = 0; const t = setInterval(() => { peak = Math.max(peak, rssMb()); pss = Math.max(pss, pssMb()); }, 500); return { stop() { clearInterval(t); return [Math.round(Math.max(peak, rssMb())), Math.round(pss)]; } }; }

const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
say(TAG + ' ' + ver);

async function page(url) {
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
// b.py's lines -> { totals: { L0, L1, L2 }, hashes: { step: hash of its last level } }
function parseB(s) {
  const totals = {}, hashes = {}, steps = {};
  for (const m of s.matchAll(/^(L\d) => shell [\d.]+s \| python [\d.]+s \| total ([\d.]+)s/gm)) totals[m[1]] = +m[2];
  const i = s.lastIndexOf('etapa (segundos)');
  if (i >= 0) for (const ln of s.slice(i).split('\n').slice(1)) { // "name (22 chars)   0.12   1.30  hash"
    const m = /^(.{22})((?:\s+(?:[\d.]+|-))+)\s+(\S+)\s*$/.exec(ln);
    if (!m) break;
    hashes[m[1].trim()] = m[3];
    steps[m[1].trim()] = m[2].trim().split(/\s+/).map((x) => (x === '-' ? 0 : +x)).reduce((a, b) => a + b, 0).toFixed(2);
  }
  return { totals, hashes, steps };
}
const runB = async (t, scales, mark, env = '') => {
  await t.p.evaluate(() => term.clear());
  await t.send(`cd /tmp && ${env}SCALES=${scales} BUDGET=1500 python3 ${t.bpy}; echo ${mark}-rc=$?\r`);
  const s = await t.until(new RegExp(mark + '-rc=\\d+\\s*\\n'), 40 * 60000);
  if (!s) { broken++; return null; }
  const r = parseB(s);
  if (!r.totals.L1) say('---- b.py gave no levels ----\n' + s.slice(-2500));
  return r;
};

const res = {};
try {
  // ---- 0. fallback ----
  {
    const t = await page(BASE + '?ukfail=1');
    const s = await t.until(/did not start[\s\S]*Start|reserve engine, InkSoC/, 120000);
    await t.p.waitForTimeout(2500); // Settings opens 1.5 s after the failure
    const st = await t.p.evaluate(() => ({ UK, fb: window.__ukFallback || '', settings: !$('panel').hidden, btn: ($('inksoc-go') || {}).textContent || '' }));
    // the button: InkSoC starts only by the user's choice
    await Promise.all([t.p.waitForNavigation({ timeout: 60000 }).catch(() => {}), t.p.evaluate(() => $('inksoc-go').click())]);
    const s3 = await t.until(/New UNIX username/, 120000);
    const after = await t.p.evaluate(() => ({ UK, url: location.search }));
    res.fallback = !!s && /ukfail/.test(st.fb) && st.settings && /InkSoC/.test(st.btn) && !!s3 && !after.UK;
    say((res.fallback ? 'PASS' : 'FAIL') + ' ?ukfail=1 -> message + Settings button -> InkSoC ' + JSON.stringify({ st, after }));
    await t.ctx.close();
    const t2 = await page(BASE + '?engine=inksoc');
    const s2 = await t2.until(/New UNIX username/, 120000);
    res.alias = !!s2 && !(await t2.p.evaluate(() => UK));
    say((res.alias ? 'PASS' : 'FAIL') + ' ?engine=inksoc -> InkSoC');
    await t2.ctx.close();
  }

  // ---- 1-3. unkernel ----
  {
    const t = await page(BASE + '?engine=unkernel');
    const ok = await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000);
    res.ukBoot = ok ? Date.now() - t.t0 : -1;
    say('[' + TAG + '] unkernel: page load -> prompt ' + res.ukBoot + ' ms');
    const ready = await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
    if (!ready || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') { broken++; throw new Error('WebAssembly catalog not ready'); }
    await t.p.evaluate(async () => {
      const f = async (u, n) => new File([await (await fetch(u)).blob()], n);
      addMount({ root: '/mnt/cat', dir: null, files: new Map(), list: '', ro: true,
        src: [{ path: 'cat/b.py', file: await f('/tests/bench/b-compare/b.py', 'b.py') }] });
    });
    await t.p.waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/cat'), null, { timeout: 30000 });
    await t.send('apk add --native python3 2>&1 | tail -n 1; python3 -c "import os,sys; print(\'py-ok\', os.uname().machine, sys.version.split()[0])"; echo apk-done\r');
    if (!(await t.until(/py-ok aarch64[\s\S]*apk-done\s*\n/, 300000))) { broken++; throw new Error('apk add --native python3'); }
    t.bpy = '/mnt/cat/b.py';
    // item M15b A/B in this job: the same b.py with every gzip/grep/sort on busybox first (INKSOC_BUSYBOX=1: the dispatcher
    // neither installs nor runs the WebAssembly builds), then the gated run with them
    res.ukBB = await runB(t, '0.05,0.25', 'bZ', 'INKSOC_BUSYBOX=1 ');
    say('[' + TAG + '] unkernel b.py, busybox gzip/grep/sort ' + JSON.stringify(res.ukBB));
    // item M15b: the first use of gzip/grep/sort installs their WebAssembly builds (inksoc-uk-setup's dispatcher), as a user
    // gets it; done here once, before the timed run (a user pays it once per disk)
    await t.send('echo ab | grep -c b; echo b a | sort; echo x | gzip -c | gzip -dc; for c in grep gzip sort; do command -v $c; done; id; ls -ld /var/lib/inksoc-lazy /run/inksoc-lazy; ls /run/inksoc-lazy; ps | grep "[a]pk"; tail -n 4 /run/inksoc-lazy/log; echo "wasm-db: $(ls /var/lib/inksoc-wasm | tr "\\n" " ")"; echo lazy-$((1+1))\r');
    const lz = await t.until(/lazy-2\s*\n/, 300000);
    res.lazy = !!lz && /wasm-db:(?=[^\n]*\bgzip\b)(?=[^\n]*\bgrep\b)(?=[^\n]*\bsort\b)/.test(lz);
    say('[' + TAG + '] lazy WASM gzip/grep/sort installed: ' + res.lazy + '\n' + (lz || '').slice(-800));
    const m = sampler();
    res.uk = await runB(t, '0.05,0.25', 'bA');
    res.ukRss = m.stop();
    res.ukNoise = await runB(t, '0.05', 'bB');
    say('[' + TAG + '] unkernel b.py ' + JSON.stringify(res.uk) + ' peak RSS/PSS ' + res.ukRss + ' MB; L1 again ' + JSON.stringify(res.ukNoise && res.ukNoise.totals));
    await t.ctx.close();
  }

  // ---- InkSoC (current engine) ----
  {
    const t = await page(BASE + '?engine=x86');
    if (!(await t.until(/New UNIX username/, 120000))) { broken++; throw new Error('InkSoC did not start'); }
    res.xBoot = Date.now() - t.t0;
    await t.send('tester\r'); await t.until(/New password/, 30000);
    await t.send('pw1\r'); await t.until(/Retype/, 30000);
    await t.send('pw1\r');
    if (!(await t.until(/tester@inksoc/, 60000))) { broken++; throw new Error('InkSoC shell'); }
    say('[' + TAG + '] InkSoC: page load -> user prompt ' + res.xBoot + ' ms');
    for (const [name, url] of [['zpkgs.tar', '/tests/zpkgs.tar'], ['b.py', '/tests/bench/b-compare/b.py']])
      await t.p.evaluate(async ([n, u]) => { const d = await (await fetch(u)).arrayBuffer(); w.postMessage({ type: 'put', name: n, data: d }, [d]); }, [name, url]);
    await t.p.waitForTimeout(1000);
    await t.send('sudo tar -xf ~/zpkgs.tar -C /; echo tar-done\r');
    await t.until(/Password/, 30000).then((s) => s && t.send('pw1\r'));
    if (!(await t.until(/tar-done\s*\n/, 180000))) { broken++; throw new Error('x86 python3'); }
    t.bpy = '~/b.py';
    const m = sampler();
    res.x = await runB(t, '0.05,0.25', 'bC');
    res.xRss = m.stop();
    say('[' + TAG + '] InkSoC b.py ' + JSON.stringify(res.x) + ' peak RSS/PSS ' + res.xRss + ' MB');
    await t.ctx.close();
  }
} catch (e) { say('ERROR ' + (e && e.stack || e)); broken++; }

// ---- verdict ----
const sum = (r) => r ? (r.totals.L1 || 0) + (r.totals.L2 || 0) : NaN;
const ukT = sum(res.uk), xT = sum(res.x);
const names = res.uk && res.x ? Object.keys(res.x.hashes) : [];
const diff = names.filter((n) => res.uk.hashes[n] !== res.x.hashes[n]);
const G = [
  ['fallback: ?ukfail=1 offers the InkSoC button (it opens InkSoC); ?engine=inksoc opens InkSoC', !!(res.fallback && res.alias), res.fallback && res.alias ? 'yes' : 'no'],
  ['boot unkernel: page load -> prompt <= 3000 ms', res.ukBoot > 0 && res.ukBoot <= 3000, res.ukBoot + ' ms (InkSoC: user prompt ' + (res.xBoot ?? '-') + ' ms)'],
  ['b.py L1+L2 output hashes equal', names.length > 0 && !diff.length && !!(res.uk && res.uk.totals.L2 && res.x.totals.L2), names.length ? (diff.length ? 'differ: ' + diff.map((n) => `${n} ${res.uk.hashes[n]}/${res.x.hashes[n]}`).join('; ') : names.length + ' steps equal') : 'no hashes'],
  ['b.py L1+L2 total time unkernel <= InkSoC', ukT <= xT, `unkernel ${ukT.toFixed(1)} s (L1 ${res.uk?.totals.L1} + L2 ${res.uk?.totals.L2}), InkSoC ${xT.toFixed(1)} s (L1 ${res.x?.totals.L1} + L2 ${res.x?.totals.L2})`],
  ['b.py L1+L2 unkernel <= InkSoC x 1.10 (owner auto-approval)', ukT <= xT * 1.10, `ratio ${(ukT / xT).toFixed(3)}; lazy WASM gzip/grep/sort installed: ${res.lazy}`],
  ['browser peak RSS during b.py L1+L2 <= 700 MB', !!res.ukRss && res.ukRss[0] > 0 && res.ukRss[0] <= 700, `unkernel RSS ${res.ukRss?.[0]} MB (PSS ${res.ukRss?.[1]}), InkSoC RSS ${res.xRss?.[0]} MB (PSS ${res.xRss?.[1]})`],
];
const stepRows = names.map((n) => `| ${n} | ${res.uk.steps[n]} | ${res.ukBB ? res.ukBB.steps[n] : '-'} | ${res.x.steps[n]} |`);
const noise = res.ukNoise ? `L1 on unkernel: ${res.uk?.totals.L1} s, again ${res.ukNoise.totals.L1} s` : 'no 2nd L1';
const md = [`### M6 gates [${TAG} ${ver}], one runner, in sequence`, '', '| gate | pass | measured |', '|---|---|---|',
  ...G.map(([n, ok, v]) => `| ${n} | ${ok ? 'PASS' : 'FAIL'} | [${TAG}] ${v} |`), `| noise (not a gate) | - | [${TAG}] ${noise} |`, '',
  `M15b A/B: unkernel with busybox gzip/grep/sort ${sum(res.ukBB).toFixed(1)} s, with the WebAssembly builds ${ukT.toFixed(1)} s`, '',
  '| step (L1+L2 s) | unkernel | unkernel busybox gzip/grep/sort | InkSoC |', '|---|---|---|---|', ...stepRows, '',
  `GATES: ${G.every((g) => g[1]) ? 'ALL PASS' : 'FAILED: ' + G.filter((g) => !g[1]).map((g) => g[0]).join(', ')}`].join('\n');
say(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
await browser.close();
srv.close();
process.exit(broken ? 1 : 0);
