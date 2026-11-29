// Item M11 step 1 (measure): split the memory step of `apk add --native python3` on the unkernel engine (M10: +356 MB PSS [CI-WebKit]).
// Stages at ?mem=384 in the real page (?engine=unkernel): fetch only (network), install from the local files (extract + data disk),
// sync (disk blocks to IndexedDB), python3 first run (JIT of guest code), warm runs, guest drop_caches, rest. The same with ?ukjit=0
// (JIT off), and the WebAssembly catalog `apk add python3`. After each stage: PSS per browser process class + SDK counters read from
// window.__uk.vm (JIT modules live/compiled, data disk blocks kept in JS, guest memory) + the guest's free/meminfo.
// Item M11c (default SCEN=mirror0,mirror): `apk add python3` (WASM catalog) with the page's same-origin mirror
// (catalog/mirror.txt -> /run/inksoc-mirror, read by the page in Range pieces) against the same without it (?ukmirror=0: wget
// through the guest network), same job; acceptance = PSS after apk add at least 150 MB lower with the mirror.
// Item M11d (same SCEN): with the mirror apk installs a stub and the page fetches/compiles the module itself (never through
// the guest); acceptance = PEAK PSS (sampled every second) over apk add + the first python3 run at least 200 MB lower than
// ?ukmirror=0, python3 prints the same hash in both runs.
// Every number is [CI-WebKit] or [CI-Chromium]. usage: BROWSER=webkit node tests/m11-apk-memory.mjs   (repo root; SCEN=native,nojit,wasm)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (u.pathname === '/wasi.js') { // test hook: expose the program Memory to page.workers()[i].evaluate
    const s = fs.readFileSync(p, 'utf8').replace('mem = inst.exports.memory;', 'mem = inst.exports.memory; self.__mem = mem;');
    res.writeHead(200, { ...h, 'content-length': Buffer.byteLength(s) }); res.end(s); return;
  }
  const size = fs.statSync(p).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8128);
const BASE = 'http://localhost:8128/index.html';

const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const MB = (b) => Math.round(b / 1048576);

// ---- browser processes: PSS / RSS by class ----
function classOf(args) {
  if (/^(bwrap|xdg-dbus-proxy|Xvfb|xvfb)/.test(args)) return null;
  if (WK) { if (/WebProcess/.test(args)) return 'web'; if (/NetworkProcess/.test(args)) return 'net'; if (/GPUProcess/.test(args)) return 'gpu'; return 'ui'; } // WPE/GTK WebKit: WPEWebProcess, WPENetworkProcess, ...
  const t = /--type=([\w-]+)/.exec(args);
  if (!t) return 'ui';
  if (t[1] === 'renderer') return 'web';
  if (t[1] === 'gpu-process') return 'gpu';
  if (t[1] === 'utility' && /network/i.test(args)) return 'net';
  return 'other';
}
function procs() {
  const o = { ui: 0, web: 0, net: 0, gpu: 0, other: 0, total: 0, rss: 0, n: 0 }, list = [];
  try {
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (!m || !/chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[3]) || /\bnode\b/.test(m[3])) continue;
      const c = classOf(m[3]);
      if (!c) continue;
      let kb = 0;
      try { kb = +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + m[1] + '/smaps_rollup', 'utf8')) || [0, 0])[1]; } catch (e) { continue; }
      o[c] += kb / 1024; o.total += kb / 1024; o.rss += +m[2] / 1024; o.n++; list.push(c + ' ' + Math.round(kb / 1024) + ' ' + m[3].replace(/\s+--.*/, '').split('/').slice(-2).join('/').slice(0, 70));
    }
  } catch (e) {}
  for (const k of Object.keys(o)) o[k] = Math.round(o[k]);
  if (process.env.PSLIST) say('  processes: ' + list.join(' | '));
  o.maps = webMaps();
  return o;
}
// round 2: inside the biggest web content process, PSS by mapping kind (/proc/PID/smaps): the big anonymous reservations (a wasm
// Memory: the guest's RAM, a program's Memory), anonymous executable (compiled wasm/JS code), other anonymous (JS heap, malloc), files
function webMaps() {
  try {
    let best = 0, pid = 0;
    for (const l of execSync('ps -eo pid=,rss=,args=', { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (m && !/\bnode\b/.test(m[3]) && /chrom|headless_shell|WebKit|MiniBrowser|pw_run/i.test(m[3]) && classOf(m[3]) === 'web' && +m[2] > best) { best = +m[2]; pid = +m[1]; }
    }
    if (!pid) return null;
    const o = { big: [], code: 0, anon: 0, file: 0 };
    let cur = null;
    const flush = () => { if (!cur) return; const mb = cur.pss / 1024; if (cur.anon && cur.size >= 256 * 1048576) o.big.push(`${(cur.size / 1073741824).toFixed(1)}G:${Math.round(mb)}`); else if (cur.anon && /x/.test(cur.perm)) o.code += mb; else if (cur.anon) o.anon += mb; else o.file += mb; };
    for (const ln of fs.readFileSync('/proc/' + pid + '/smaps', 'utf8').split('\n')) {
      const h = /^([0-9a-f]+)-([0-9a-f]+)\s+(\S+)\s+\S+\s+\S+\s+(\d+)\s*(.*)$/.exec(ln);
      if (h) { flush(); cur = { size: Number(BigInt('0x' + h[2]) - BigInt('0x' + h[1])), perm: h[3], anon: h[4] === '0' && !/^\//.test(h[5]), pss: 0 }; continue; }
      const p = /^Pss:\s+(\d+)/.exec(ln); if (p && cur) cur.pss = +p[1];
    }
    flush();
    o.big = o.big.filter((x) => !/:0$/.test(x)); o.code = Math.round(o.code); o.anon = Math.round(o.anon); o.file = Math.round(o.file);
    return o;
  } catch (e) { return { err: String(e && e.message || e) }; }
}


// ---- in-page counters (test only, read from window.__uk.vm, the unkernel SDK objects) ----
async function counters(p) {
  const one = p.evaluate(async () => {
    const o = {};
    try {
      const vm = window.__uk && window.__uk.vm, k = vm && vm.kernel;
      if (!k) return { none: 1 };
      try { o.guestMem = k.memory && k.memory.buffer ? Math.round(k.memory.buffer.byteLength / 1048576) : -1; } catch (e) {}
      const j = k.jit && k.jit.stats;
      if (j) o.jit = { on: j.enabled, compiled: j.compiled, live: j.live, maxLive: j.maxLive, freed: j.freed, retained: j.retained, maxRetained: j.maxRetained, bytes: j.bytes, ms: Math.round(j.compileMs) };
      const b = k.block;
      if (b) {
        o.blk = b.stats ? { r: b.stats.reads, w: b.stats.writes, f: b.stats.flushes } : null; o.disks = [];
        for (const d of b.disks || []) {
          const x = { t: d && d.constructor ? d.constructor.name : '?' };
          const c = d.mem ? d : d.inner && d.inner.mem ? d.inner : null;
          if (c) { let n = 0; for (const v of c.mem.values()) n += v.length; x.memMB = +(n / 1048576).toFixed(1); x.mem = c.mem.size; x.dirty = c.dirty.size; x.ahead = c.ahead.size; x.stored = c.stored.size; x.saves = c.stats && c.stats.saves; }
          const h = (d.inner && (d.inner.base || d.inner.inner)) || d.base;
          if (h && h.chunks) x.httpMB = +((h.chunks.size * (h.chunkSize || 0)) / 1048576).toFixed(1);
          o.disks.push(x);
        }
      }
      const ik = window.__uk.inkwasi; if (ik) o.inkwasi = { ...ik };
      o.gcNudges = window.__uk.gcNudges;
      if (window.__uk.mirror) o.mirror = { ...window.__uk.mirror };
    } catch (e) { o.err = String(e && e.message || e); }
    try { o.heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null; } catch (e) {}
    try { const s = await navigator.storage.estimate(); o.idbMB = Math.round(s.usage / 1048576); } catch (e) {}
    return o;
  }).catch((e) => ({ err: String(e) }));
  return Promise.race([one, new Promise((r) => setTimeout(() => r(null), 3000))]);
}

async function page(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { say('---- terminal ----\n' + s.slice(-2000)); return null; } await p.waitForTimeout(250); } };
  const send = (t) => p.evaluate((t) => send(t), t);
  const t0 = Date.now();
  await p.goto(url);
  await p.evaluate(() => { if (!w) $('start').click(); });
  return { ctx, p, text, until, send, t0 };
}
let seq = 0;
async function sh(t, cmd, ms = 600000) { // one shell line; its output between markers, exit code, ms
  const id = 'q' + (++seq);
  await t.p.evaluate(() => term.clear());
  const t0 = Date.now();
  await t.send(`echo ${id}-a; ${cmd}; echo ${id}-rc=$?\r`);
  const s = await t.until(new RegExp(id + '-rc=\\d+\\s*\\n'), ms);
  const took = Date.now() - t0;
  if (!s) return { out: null, ms: took };
  const a = s.lastIndexOf(id + '-a\n'), b = s.lastIndexOf(id + '-rc=');
  return { out: s.slice(a >= 0 ? a + id.length + 3 : 0, b), rc: +(/-rc=(\d+)/.exec(s.slice(b)) || [0, -1])[1], ms: took };
}
async function guest(t) {
  const r = await sh(t, "free -m | sed -n 2p; grep -E '^(Cached|Shmem|Buffers|AnonPages|Slab):' /proc/meminfo | tr -s ' ' | tr '\\n' ' '; echo; df -m / /tmp 2>/dev/null | tail -n 2 | tr -s ' ' | tr '\\n' ';'; echo", 60000);
  if (!r.out) return null;
  const L = r.out.split('\n').filter((x) => !/^\s*$/.test(x) && !/-a$/.test(x));
  const m = /Mem:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/.exec(r.out);
  return { free: m ? `${m[2]}/${m[5]}/${m[1]}` : '?', mi: (L.find((x) => /Cached:/.test(x)) || '').trim(), df: (L.find((x) => /;/.test(x)) || '').trim() };
}

async function boot(browser, q) {
  const t = await page(browser, BASE + '?engine=unkernel' + (/mem=/.test(q) ? '' : '&mem=384') + q);
  if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
  const ready = await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  if (!ready || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
  await t.p.waitForTimeout(4000);
  return t;
}

// one scenario: [stage, shell line or async fn]; PSS + counters + guest view after each stage
async function scenario(name, q, steps) {
  const R = { name, rows: [] };
  const browser = await (WK ? webkit : chromium).launch();
  R.ver = browser.version();
  try {
    const t = await boot(browser, q);
    const snap = async (stage, ms, rc) => {
      await t.p.waitForTimeout(1500);
      const row = { stage, ms, rc, ps: procs(), c: await counters(t.p), g: await guest(t) };
      R.rows.push(row);
      say(`[${TAG}] ${name} | ${stage} (${ms ?? '-'} ms rc ${rc ?? '-'}): PSS ${JSON.stringify(row.ps)} c ${JSON.stringify(row.c)} g ${JSON.stringify(row.g)}`);
    };
    await snap('idle');
    for (const [stage, cmd, ms] of steps) {
      if (typeof cmd === 'function') { const t0 = Date.now(); await cmd(t, R); await snap(stage, Date.now() - t0); continue; }
      let pk = 0; // item M11d: the highest PSS total while the stage runs (every second)
      const timer = setInterval(() => { try { pk = Math.max(pk, procs().total); } catch (e) {} }, 1000);
      const r = cmd.root ? await asRoot(t, cmd.root, ms) : await sh(t, cmd, ms || 600000);
      clearInterval(timer);
      if (r.out == null) { say(`${name} ${stage}: timeout`); R.err = stage + ' timeout'; break; }
      say(`  ${stage} out: ${r.out.trim().split('\n').slice(-3).join(' | ').slice(0, 300)}`);
      (R.outs = R.outs || {})[stage] = r.out;
      await snap(stage, r.ms, r.rc);
      const row = R.rows[R.rows.length - 1]; row.peak = Math.max(pk, row.ps.total);
    }
    await t.ctx.close();
  } catch (e) { say('ERROR ' + name + ' ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
  await browser.close().catch(() => {});
  return R;
}

// a root command through the SDK (vm.exec, as the page's ☰ Store does): the terminal user is not root (round 1: apk fetch/add failed)
async function asRoot(t, cmd, ms = 600000) {
  const t0 = Date.now();
  const r = await t.p.evaluate(async ([c, ms]) => {
    try { const r = await window.__uk.vm.exec('sh', ['-c', 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; ' + c], { user: 'root', timeout: ms });
      return { out: String(r.stdout || '') + String(r.stderr || ''), rc: r.exitCode }; } catch (e) { return { out: 'exec error ' + (e && e.message || e), rc: -1 }; }
  }, [cmd, ms]).catch((e) => ({ out: 'evaluate error ' + e, rc: -1 }));
  return { ...r, ms: Date.now() - t0 };
}
const gc = async (t) => { // Chromium: a real GC through CDP (garbage vs kept); WebKit: only a pause
  if (WK) { await t.p.waitForTimeout(15000); return; }
  try { const s = await t.ctx.newCDPSession(t.p); await s.send('HeapProfiler.collectGarbage'); await t.p.waitForTimeout(3000); await s.send('HeapProfiler.collectGarbage'); } catch (e) { say('gc: ' + e); }
  await t.p.waitForTimeout(5000);
};
const PK = '/tmp/pk', PYURL = 'https://github.com/InkDOSHub/InkShell/releases/download/wasm-tools-37/python3.wasm';
const native = [
  ['fetch: apk fetch -R python3 to /tmp (root; network + tmp file)', { root: `apk update -q >/dev/null 2>&1; /sbin/apk fetch -q -R -o ${PK} python3 2>&1 | tail -n 2; ls ${PK} | wc -l; du -sm ${PK}` }],
  ['install: apk add of the local files (root; extract + data disk)', { root: `/sbin/apk add -q --no-network ${PK}/*.apk 2>&1 | tail -n 2; rm -rf ${PK}` }],
  ['python3 1st run (native aarch64, JIT)', 'python3 -c "import os,sys; print(\'py-ok\', os.uname().machine)"'],
  ['python3 -c pass x5 (warm)', 'for i in 1 2 3 4 5; do python3 -c pass; done'],
  ['guest drop_caches (root)', { root: 'sync; echo 3 > /proc/sys/vm/drop_caches' }],
  ['rest + GC', gc],
];
const wasm = [
  ['wget python3.wasm to /dev/null (network only, no disk)', `wget -q -O /dev/null ${PYURL}; echo got`],
  ['wget python3.wasm to /tmp + rm (network + guest file)', `wget -q -O /tmp/p.wasm ${PYURL}; ls -l /tmp/p.wasm | tr -s ' ' | cut -d' ' -f5; rm -f /tmp/p.wasm`],
  ['apk add python3 (WASM catalog)', 'apk add python3 2>&1 | tail -n 1'],
  ['python3 1st run (WASM: compile 31 MB Module)', 'python3 -c "print(\'wpy-ok\')"'],
  ['python3 -c pass x5 (WASM, warm)', 'for i in 1 2 3 4 5; do python3 -c pass; done'],
  ['rest + GC', gc],
];
// round 3, the acceptance: the M10 sequence (apk add --native python3 in the terminal, python3 warm time, b.py L1+L2 peak + hashes),
// with the fix (GC nudge after guest traffic, unkernel.js) and without it (?ukgc=0), same job
function parseB(s) {
  const totals = {}, hashes = {};
  for (const m of s.matchAll(/^(L\d) => shell [\d.]+s \| python [\d.]+s \| total ([\d.]+)s/gm)) totals[m[1]] = +m[2];
  const i = s.lastIndexOf('etapa (segundos)');
  if (i >= 0) for (const ln of s.slice(i).split('\n').slice(1)) {
    const m = /^(.{22})((?:\s+(?:[\d.]+|-))+)\s+(\S+)\s*$/.exec(ln);
    if (!m) break;
    hashes[m[1].trim()] = m[3];
  }
  return { totals, hashes };
}
const accept = [
  ['apk add --native python3 (M10 step)', 'apk add --native python3 2>&1 | tail -n 1; python3 -c "import os,sys; print(\'py-ok\', os.uname().machine)"'],
  ['python3 -c pass x10 (warm time)', async (t, R) => {
    await sh(t, 'python3 -c pass', 60000);
    const r = await sh(t, 'i=0; while [ $i -lt 10 ]; do python3 -c pass; i=$((i+1)); done', 120000);
    R.warm = Math.round(r.ms / 10);
  }],
  ['b.py L1+L2 (peak = highest sample)', async (t, R) => {
    await t.p.evaluate(async () => {
      const f = async (u, n) => new File([await (await fetch(u)).blob()], n);
      addMount({ root: '/mnt/cat', dir: null, files: new Map(), list: '', ro: true, src: [{ path: 'cat/b.py', file: await f('/tests/bench/b-compare/b.py', 'b.py') }] });
    });
    await t.p.waitForFunction(() => (window.__uk.mounts || []).includes('/mnt/cat'), null, { timeout: 30000 }).catch(() => {});
    let peak = null, busy = false;
    const timer = setInterval(() => { if (busy) return; busy = true; try { const ps = procs(); if (!peak || ps.total > peak.total) peak = ps; } finally { busy = false; } }, 1000);
    const r = await sh(t, 'cd /tmp && SCALES=0.05,0.25 BUDGET=1500 python3 /mnt/cat/b.py; cd', 12 * 60000);
    clearInterval(timer);
    R.peak = peak; R.b = r.out ? parseB(r.out) : null;
    say(`[${TAG}] ${R.name} b.py: peak ${JSON.stringify(peak)} b ${JSON.stringify(R.b)}`);
  }],
];
// item M11c: the WASM catalog apk add with and without the page mirror
const mir = [
  ['apk add python3 (WASM catalog)', 'apk add python3 2>&1 | tr "\\r" "\\n" | grep -v "MB.*%" | tail -n 12; echo "size=$(wc -c < /usr/local/bin/python3)"'],
  ['python3 1st run (WASM)', 'python3 -c "import hashlib; print(\'wpy-ok\', hashlib.sha256(b\'inkshell-m11d\').hexdigest())"'],
  ['python3 -c pass x3 (warm)', 'for i in 1 2 3; do python3 -c pass; done'],
  ['rest (15 s; Chromium: GC)', gc],
];
const runs = [];
for (const s of (process.env.SCEN || 'mirror0,mirror').split(',')) {
  if (s === 'mirror0') runs.push(await scenario('no mirror (?ukmirror=0): wget in the guest', '&ukmirror=0', mir));
  if (s === 'mirror') runs.push(await scenario('page mirror (same origin)', '', mir));
  if (s === 'accept') runs.push(await scenario('M10 sequence, fix on', '', accept));
  if (s === 'accept0') runs.push(await scenario('M10 sequence, fix off (?ukgc=0)', '&ukgc=0', accept));
  if (s === 'wasm') runs.push(await scenario('WASM catalog apk, fix on', '', wasm));
  if (s === 'wasm0') runs.push(await scenario('WASM catalog apk, fix off (?ukgc=0)', '&ukgc=0', wasm));
  if (s === 'native') runs.push(await scenario('native apk (root)', '', native));
  if (s === 'wasm192') runs.push(await scenario('WASM catalog apk, ?mem=192', '&mem=192', wasm));
}

// ---- report ----
const md = [`### M11 apk add memory split [${TAG} ${runs.find((r) => r.ver)?.ver || '?'}], ?mem=384 unless named, PSS MB (smaps_rollup), one job`, ''];
for (const r of runs) {
  md.push(`#### ${r.name}${r.err ? ' (ERROR ' + r.err + ')' : ''}`, '', '| stage | ms | PSS total | Δ | web | net | ui | JIT live/compiled/retained, MB in | data disk in JS MB (blocks, dirty) | guest MB used/cache/total | guest meminfo kB | heap MB | IDB MB | web process maps MB: big anon (size:PSS) / code / other anon / files |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  let prev = null;
  for (const x of r.rows) {
    const c = x.c || {}, j = c.jit, dd = (c.disks || []).filter((d) => d.memMB != null);
    md.push(`| ${x.stage} | ${x.ms ?? '-'} | **${x.ps.total}** | ${prev != null ? (x.ps.total - prev >= 0 ? '+' : '') + (x.ps.total - prev) : '-'} | ${x.ps.web} | ${x.ps.net} | ${x.ps.ui} | ${j ? `${j.live}/${j.compiled}/${j.retained}, ${(j.bytes / 1048576).toFixed(1)}` : '-'} | ${dd.map((d) => `${d.memMB} (${d.mem}, ${d.dirty})`).join(' + ') || '-'} | ${x.g ? x.g.free : '-'} | ${x.g ? x.g.mi.replace(/ kB/g, '') : '-'} | ${c.heap ?? '-'} | ${c.idbMB ?? '-'} | ${x.ps.maps && !x.ps.maps.err ? `${x.ps.maps.big.join(' ') || '-'} / ${x.ps.maps.code} / ${x.ps.maps.anon} / ${x.ps.maps.file}` : '-'} |`);
    prev = x.ps.total;
  }
  md.push('');
}
const acc = runs.filter((r) => r.peak || r.warm);
if (acc.length) {
  const h0 = acc[0].b && JSON.stringify(acc[0].b.hashes);
  md.push(`#### Acceptance (M10 sequence) [${TAG}]`, '', '| run | PSS after apk add | warm python3 -c pass ms (x10 in the terminal) | b.py L1 / L2 s | L2 peak PSS (ui/web/net) | L2 hashes = first run | GC nudges |', '|---|---|---|---|---|---|---|');
  for (const r of acc) {
    const a = r.rows.find((x) => /apk add/.test(x.stage)), last = r.rows[r.rows.length - 1];
    const h = r.b && JSON.stringify(r.b.hashes);
    md.push(`| ${r.name} | **${a ? a.ps.total : '-'}** | ${r.warm ?? '-'} | ${r.b ? `${r.b.totals.L1 ?? '-'} / ${r.b.totals.L2 ?? '-'}` : '-'} | ${r.peak ? `**${r.peak.total}** (${r.peak.ui}/${r.peak.web}/${r.peak.net})` : '-'} | ${h && Object.keys(r.b.hashes).length ? (h === h0 ? 'same' : 'DIFFERENT') : 'no hashes'} | ${last && last.c ? last.c.gcNudges ?? '-' : '-'} |`);
  }
  md.push('');
}
// ---- M11c acceptance ----
const mr = runs.filter((r) => /mirror/.test(r.name));
let fail = false;
if (mr.length) {
  md.push(`#### M11d acceptance: apk add python3 + 1st run with / without the page mirror (stub) [${TAG}]`, '', '| run | PSS idle | PSS after apk add | **peak PSS apk add + 1st python3** | apk add ms | 1st python3 ms | PSS after python3 x4 + rest | guest file bytes | page fetched (files / MB / ms) | python3 hash |', '|---|---|---|---|---|---|---|---|---|---|');
  const v = {};
  for (const r of mr) {
    const idle = r.rows[0], a = r.rows.find((x) => /apk add/.test(x.stage)), last = r.rows[r.rows.length - 1];
    const p1 = r.rows.find((x) => /1st run/.test(x.stage));
    const o = r.outs || {}, ao = o['apk add python3 (WASM catalog)'] || '', size = +((/size=(\d+)/.exec(ao) || [0, -1])[1]);
    const from = /from this page's mirror/.test(ao) && size > 0 && size < 4096;
    const hm = /wpy-ok ([0-9a-f]{64})/.exec(o['python3 1st run (WASM)'] || ''), ok = !!hm && /OK: python3 installed/.test(ao);
    const peak = Math.max(a ? a.peak || a.ps.total : 0, p1 ? p1.peak || p1.ps.total : 0) || null;
    const mm = last && last.c && last.c.mirror;
    v[/ukmirror=0/.test(r.name) ? 'off' : 'on'] = { a: a && a.ps.total, peak, from, ok, hash: hm && hm[1] };
    md.push(`| ${r.name} | ${idle ? idle.ps.total : '-'} | ${a ? a.ps.total : '-'} | **${peak ?? '-'}** | ${a ? a.ms : '-'} | ${p1 ? p1.ms : '-'} | ${last ? last.ps.total : '-'} | ${size} | ${mm && mm.fetched != null ? `${mm.fetched} / ${MB(mm.bytes || 0)} / ${mm.ms}` : '-'} | ${hm ? hm[1].slice(0, 16) : 'NO'} |`);
  }
  if (v.on && v.off) {
    const d = v.off.peak - v.on.peak, d2 = v.off.a - v.on.a;
    md.push('', `Peak PSS over apk add + 1st python3: ${v.off.peak} without -> ${v.on.peak} with the mirror = **${d >= 0 ? '-' : '+'}${Math.abs(d)} MB** (target: at least -200); after apk add ${d2 >= 0 ? '-' : '+'}${Math.abs(d2)} MB [${TAG}]`);
    md.push('', `python3 hash: ${v.on.hash && v.on.hash === v.off.hash ? 'same' : 'DIFFERENT'}`);
    if (!v.on.ok || !v.off.ok || !v.on.from || v.off.from || v.on.hash !== v.off.hash) { fail = true; md.push('', 'FAIL: python3 not installed/running, different hash, or the stub not used (or used with ?ukmirror=0)'); }
  }
  md.push('');
}
md.push(`All numbers [${TAG}]; WebKit on Linux is not iPad Safari.`);
const out = md.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
srv.close();
process.exit(!fail && runs.some((r) => r.rows.length > 3) ? 0 : 1);
