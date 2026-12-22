// item MON-COST: what the resource bar (monitor.js) costs the guest. The bar samples /proc, df and du in the guest; before this item
// it ran about 10 processes every 2 s. Checks: (1) the new sampling command gives the same sections as the old one; (2) the bar
// still fills (CPU/memory/disk levels, "Running · up"); (3) samples: every ~10 s with no card open, every ~2 s with one open;
// (4) A/B on one page, interleaved: a guest shell loop timed in the guest with the sampler on vs off (off = the sampler sees no vm),
// median of ROUNDS (3). Goal: on vs off under 1%, or inside the noise (the spread of the off runs); (5) the first CPU level comes within
// 7 s of "Running" (two samples 2 s apart, not 10 s); (6) a tab shown again samples within 5 s; (7) the card's graph is drawn by time.
// usage: BROWSER=webkit node tests/mon-cost.mjs   (N=loop count, ROUNDS)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium', TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const N = +(process.env.N || 300000), ROUNDS = +(process.env.ROUNDS || 3);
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
}).listen(8144);
const checks = []; let err = '';
const ok = (name, pass, info) => { checks.push({ name, pass: !!pass, info }); console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'mon-')), { viewport: { width: 1200, height: 800 } });
const p = ctx.pages()[0] || await ctx.newPage();
p.on('dialog', (d) => d.accept().catch(() => {}));
const screen = () => p.evaluate(() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); });
let res = { on: [], off: [] };
try {
  await p.goto('http://localhost:8144/index.html?engine=unkernel&net=0');
  await p.evaluate(() => { if (!w) $('start').click(); });
  // the first levels after the boot: "Running", then a CPU level above 0% (0% is also what the bar shows before it has one; the set-up keeps the CPU busy)
  const mark = async (f) => (await p.waitForFunction(f, null, { timeout: 240000, polling: 100 })).evaluate(() => performance.now());
  const tRun = await mark(() => /^Running/.test((document.getElementById('ukb-st') || {}).textContent || ''));
  const tCpu = await mark(() => parseFloat(((document.getElementById('ukb-cpu') || {}).style || {}).height) > 0);
  ok('the first CPU level comes within 7 s of "Running"', tCpu - tRun < 7000, `${((tCpu - tRun) / 1000).toFixed(1)} s`);
  await p.waitForFunction(() => !!w && bootTail === null && window.__uk && window.__uk.vm, null, { timeout: 240000, polling: 500 });
  await p.waitForTimeout(+(process.env.SETTLE || 25000)); // the set-up, preinstall and first refresh settle

  // (1) the old command (cat + echo markers) and the new one (one head) give the same sections
  const same = await p.evaluate(async () => {
    const vm = __uk.vm, run = async (c) => (await vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 10000 })).stdout || '';
    const OLD = 'cat /proc/stat; echo @L; cat /proc/loadavg; echo @M; cat /proc/meminfo; echo @U; cat /proc/uptime; echo @N; cat /proc/net/dev; echo @K; cat /proc/diskstats';
    const NEW = 'cd /proc && /bin/busybox head -n 9999 stat loadavg meminfo uptime net/dev diskstats';
    const HEAD = { stat: 'S', loadavg: 'L', meminfo: 'M', uptime: 'U', 'net/dev': 'N', diskstats: 'K' };
    const parse = (t) => { const sec = {}; let cur = 'S'; for (const l of t.split('\n')) { const m = /^@([A-Z])$/.exec(l) || /^==> (.+) <==$/.exec(l); if (m) { cur = HEAD[m[1]] || m[1]; continue; } if (l === '') continue; (sec[cur] = sec[cur] || []).push(l); } return sec; };
    const a = parse(await run(OLD)), b = parse(await run(NEW));
    // values move between the two reads; the shape must not: same sections, same lines, same first word of each line
    const first = (k, l) => (k === 'U' || k === 'L' ? '#' : l.trim().split(/\s+/)[0]); // uptime and loadavg are values only
    const shape = (s) => Object.keys(s).sort().map((k) => k + ':' + s[k].length + ':' + s[k].map((l) => first(k, l)).join(',')).join('|');
    const df1 = await run('df -k / /data 2>/dev/null'), df2 = await run('/bin/busybox df -k / /data 2>/dev/null');
    const diff = Object.keys({ ...a, ...b }).filter((k) => JSON.stringify((a[k] || []).map((l) => first(k, l))) !== JSON.stringify((b[k] || []).map((l) => first(k, l)))).map((k) => k + ' old ' + JSON.stringify((a[k] || []).map((l) => first(k, l))).slice(0, 200) + ' new ' + JSON.stringify((b[k] || []).map((l) => first(k, l))).slice(0, 200)).join(' ; ');
    return { diff, ok: shape(a) === shape(b) && df1.split('\n')[0] === df2.split('\n')[0] && df1.split('\n').length === df2.split('\n').length, a: shape(a).slice(0, 160), b: shape(b).slice(0, 160), keys: Object.keys(b).join('') };
  });
  ok('the new sampling command gives the same sections as the old one', same.ok, same.ok ? `sections ${same.keys}` : `differs: ${same.diff || 'df lines'}`);

  // (2) the bar fills
  await p.waitForTimeout(11000);
  const bar = await p.evaluate(() => ({ st: (document.getElementById('ukb-st') || {}).textContent || '', cpu: (document.getElementById('ukb-cpu') || { style: {} }).style.height, mem: (document.getElementById('ukb-mem') || { style: {} }).style.height, disk: (document.getElementById('ukb-disk') || { style: {} }).style.height }));
  ok('the bar shows the machine', /^Running · up/.test(bar.st) && /%$/.test(bar.cpu) && parseFloat(bar.mem) > 0 && parseFloat(bar.disk) > 0, `"${bar.st}", cpu ${bar.cpu}, memory ${bar.mem}, disk ${bar.disk}`);

  // count the sampler's guest execs from here on (the getter is read only by monitor.js; tests and the page use their own vm)
  await p.evaluate(() => { const real = __uk.vm; window.__realVm = real; window.__monOff = false; window.__execs = 0; window.__done = []; const wrap = new Proxy(real, { get(t, k) { const v = t[k]; if (k === 'exec') return async (...a) => { window.__execs++; const o = await v.apply(t, a); window.__done.push(performance.now()); return o; }; return typeof v === 'function' ? v.bind(t) : v; } }); Object.defineProperty(__uk, 'vm', { get() { return window.__monOff ? null : wrap; }, configurable: true }); });

  // (3) the sampling period: no card open, then the memory card open
  await p.evaluate(() => { window.__execs = 0; window.__done = []; }); await p.waitForTimeout(30000);
  const closed = await p.evaluate(() => window.__execs);
  await p.evaluate(() => document.querySelector('#ukbar .ind[data-k="mem"]').click());
  await p.evaluate(() => { window.__execs = 0; }); await p.waitForTimeout(20000);
  const opened = await p.evaluate(() => window.__execs), card = await p.evaluate(() => (document.getElementById('ukpop') || {}).textContent || '');
  const shown = await p.evaluate(() => ({ at: window.__done.slice(), pts: ((document.querySelector('#ukpop .gr polyline') || { getAttribute: () => '' }).getAttribute('points') || '').split(' ').filter(Boolean).map((q) => parseFloat(q)) }));
  await p.evaluate(() => document.querySelector('#ukbar .ind[data-k="mem"]').click());
  ok('samples: every ~10 s with no card, every ~2 s with a card open', closed >= 2 && closed <= 4 && opened >= 8 && /Total/.test(card), `${closed} in 30 s closed, ${opened} in 20 s open; card ${/Total/.test(card) ? 'shows Total' : 'empty'}`);

  // the graph covers 2 minutes in 300 units: samples 10 s apart are 25 units apart, 2 s apart 5 units (read with the card open)
  const gr = shown.pts.slice(-shown.at.length), at = shown.at.slice(-gr.length), off1 = gr.map((x, i) => Math.abs((gr[gr.length - 1] - x) - 2.5 * (at[at.length - 1] - at[i]) / 1000));
  const far = at.length ? (at[at.length - 1] - at[0]) / 1000 : 0;
  ok('the graph is drawn by time', gr.length >= 10 && far >= 30 && Math.max(...off1) < 5, `${gr.length} points over ${far.toFixed(0)} s, largest error ${(Math.max(...off1) / 2.5).toFixed(1)} s`);

  // a tab that was hidden: no sample while hidden, a new one soon after it is shown. Hidden right after a sample and for 13 s, so a
  // period that also counts while hidden is caught (its next sample would come at 20 s)
  const h0 = await p.evaluate(() => window.__done.length);
  await p.waitForFunction((n) => window.__done.length > n, h0, { timeout: 60000, polling: 100 });
  const vis = await p.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    const a = window.__execs; await wait(13000); const inHidden = window.__execs - a;
    delete document.hidden; const t = performance.now(), b = window.__execs;
    while (window.__execs === b && performance.now() - t < 15000) await wait(50);
    return { inHidden, ms: Math.round(performance.now() - t) };
  });
  ok('a tab shown again samples within 5 s', vis.inHidden === 0 && vis.ms < 5000, `${vis.ms} ms after it is shown, ${vis.inHidden} samples while hidden`);

  // (4) guest process starts per minute caused by the bar, no card open: /proc/stat "processes" over 30 s, sampler on minus off
  const forks = () => p.evaluate(async () => { const r = await window.__realVm.exec('/bin/busybox', ['cat', '/proc/stat'], { user: 'root', timeout: 10000 }); return +((/^processes (\d+)/m.exec(r.stdout || '') || [])[1] || 0); });
  const perMin = {};
  for (const mode of ['off', 'on', 'off2', 'on2']) {
    await p.evaluate((off) => { window.__monOff = off; }, mode.startsWith('off'));
    await p.waitForTimeout(2500); const f0 = await forks(); await p.waitForTimeout(30000); const f1 = await forks();
    perMin[mode] = (f1 - f0 - 1) * 2; // -1: the first read itself
  }
  const byBar = Math.round(((perMin.on + perMin.on2) - (perMin.off + perMin.off2)) / 2);
  ok('guest process starts per minute from the bar (no card open) at most 30', byBar <= 30, `${byBar}/min (on ${perMin.on}, ${perMin.on2}; off ${perMin.off}, ${perMin.off2})`);

  // (5) A/B: sampler on vs off, interleaved
  for (let r = 0; r < ROUNDS; r++) for (const mode of (r % 2 ? ['off', 'on'] : ['on', 'off'])) {
    await p.evaluate((off) => { window.__monOff = off; window.__execs = 0; }, mode === 'off');
    await p.waitForTimeout(2500);
    const tag = 'MC' + r + mode;
    await p.evaluate(() => term.clear());
    await p.evaluate(([n, t]) => send(`a=$(cut -d' ' -f1 /proc/uptime); i=0; while [ $i -lt ${n} ]; do i=$((i+1)); done; b=$(cut -d' ' -f1 /proc/uptime); echo ${t}=$(echo "$a $b" | awk '{printf "%d", ($2-$1)*1000}')\r`), [N, tag]);
    await p.waitForFunction((t) => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return new RegExp('^' + t + '=\\d+', 'm').test(o.join('\n')); }, tag, { timeout: 900000, polling: 500 });
    const ms = +new RegExp('^' + tag + '=(\\d+)', 'm').exec(await screen())[1], ex = await p.evaluate(() => window.__execs);
    res[mode].push(ms); console.log(`round ${r} ${mode}: ${ms} ms, sampler runs ${ex}`);
  }
  const on = med(res.on), off = med(res.off), ratio = on / off, noise = (Math.max(...res.off) - Math.min(...res.off)) / off;
  ok('sampler cost: on vs off under 1% or inside the noise', ratio < 1.01 || ratio - 1 <= noise, `on median ${on} ms [${res.on}], off median ${off} ms [${res.off}]: ${((ratio - 1) * 100).toFixed(1)}% (noise of the off runs ${(noise * 100).toFixed(1)}%)`);
} catch (e) { err = String(e && e.message || e).slice(0, 200); console.log('ERROR ' + err); }
const good = checks.filter((c) => c.pass).length, all = !err && checks.length === 8 && good === 8;
const sum = ['=== SUMMARY ===', `${TAG} MON-COST: the resource bar's cost to the guest (loop ${N}, ${ROUNDS} rounds)`, ...checks.map((c) => `${c.pass ? 'OK  ' : 'FAIL'} ${c.name}: ${c.info}`),
  `RESULT ${all ? 'OK' : 'FAIL'} ${good}/${checks.length}${err ? '; ERROR ' + err : ''}`].join('\n');
console.log(sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
await ctx.close(); srv.close(); process.exit(all ? 0 : 1);
