// Item M17 acceptance: `apk add python3` (WebAssembly catalog, the 31 MB module through the guest's Wisp network) on the unkernel
// engine, PSS step idle -> after apk add, with InkShell's patched SDK host channels (zero-copy recv + buffer pools, M17:
// vendor/unkernel/INKSHELL.patch, inkwasi.js, mnt-fs.js) against the stock files of STOCK_REF (default: the commit before M17), same
// job, same browser. Stock = a second local server (port 8129, another origin) serving those files from git; everything else equal.
// Then (patched only) the WASM pipe probe: `apk add gzip` + `seq | gzip -c | gzip -dc | wc -c` under `timeout` (the M15/M16 WebKit hang).
// Built from tests/m11-apk-memory.mjs (#157/#169). Every number is [CI-WebKit] or [CI-Chromium].
// usage: BROWSER=webkit node tests/m17-zero-copy.mjs   (repo root, git history with STOCK_REF; SCEN=patched,stock,pipe)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
const STOCK_REF = process.env.STOCK_REF || '2f695bb';
const STOCK = ['vendor/unkernel/web.mjs', 'vendor/unkernel/_chunks/core.mjs', 'vendor/unkernel/_chunks/vk-host.mjs', 'vendor/unkernel/_chunks/vk-shader.mjs', 'inkwasi.js', 'mnt-fs.js'];
const stock = new Map(STOCK.map((f) => [f, execSync(`git show ${STOCK_REF}:${f}`, { maxBuffer: 1 << 26 })]));
let stockServed = 0;
function serve(port, over) {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), rel = decodeURIComponent(u.pathname).replace(/^\/+/, ''), p = path.join(root, rel);
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
    const h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
    if (over && over.has(rel)) { const b = over.get(rel); stockServed++; res.writeHead(200, { ...h, 'content-length': b.length }); res.end(b); return; }
    const size = fs.statSync(p).size;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
      fs.createReadStream(p, { start: a, end: b }).pipe(res);
    } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
  }).listen(port);
}
const servers = [serve(8128, null), serve(8129, stock)];
const BASES = { patched: 'http://localhost:8128/index.html', stock: 'http://localhost:8129/index.html' };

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

async function boot(browser, q, base) {
  const t = await page(browser, base + '?engine=unkernel' + (/mem=/.test(q) ? '' : '&mem=384') + q);
  if (!(await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 180000))) throw new Error('no prompt');
  const ready = await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
  if (!ready || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
  await t.p.waitForTimeout(4000);
  return t;
}

// one scenario: [stage, shell line or async fn]; PSS + counters + guest view after each stage
async function scenario(name, q, steps, base = BASES.patched) {
  const R = { name, rows: [] };
  const browser = await (WK ? webkit : chromium).launch();
  R.ver = browser.version();
  try {
    const t = await boot(browser, q, base);
    const snap = async (stage, ms, rc) => {
      await t.p.waitForTimeout(1500);
      const row = { stage, ms, rc, ps: procs(), c: await counters(t.p), g: await guest(t) };
      R.rows.push(row);
      say(`[${TAG}] ${name} | ${stage} (${ms ?? '-'} ms rc ${rc ?? '-'}): PSS ${JSON.stringify(row.ps)} c ${JSON.stringify(row.c)} g ${JSON.stringify(row.g)}`);
    };
    await snap('idle');
    for (const [stage, cmd, ms] of steps) {
      if (typeof cmd === 'function') { const t0 = Date.now(); await cmd(t, R); await snap(stage, Date.now() - t0); continue; }
      const r = cmd.root ? await asRoot(t, cmd.root, ms) : await sh(t, cmd, ms || 600000);
      if (r.out == null) { say(`${name} ${stage}: timeout`); R.err = stage + ' timeout'; break; }
      say(`  ${stage} out: ${r.out.trim().split('\n').slice(-3).join(' | ').slice(0, 300)}`);
      (R.outs = R.outs || {})[stage] = r.out;
      await snap(stage, r.ms, r.rc);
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
const apk = [
  ['apk add python3 (WASM catalog, 31 MB through Wisp)', 'apk add python3 2>&1 | tr "\\r" "\\n" | grep -v "MB.*%" | tail -n 3'],
  ['python3 1st run (WASM: module read back over vsock + compile)', 'python3 -c "print(\'wpy-ok\')"'],
  ['python3 -c pass x3 (warm)', 'for i in 1 2 3; do python3 -c pass; done'],
  ['rest (15 s; Chromium: GC)', gc],
];
const pipe = [
  ['apk add gzip (WASM catalog)', 'apk add gzip 2>&1 | tail -n 1; ls -l $(command -v gzip)'],
  ['pipe: seq 1 300000 | gzip -c | gzip -dc | wc -c (timeout 240)', 'timeout 240 sh -c "seq 1 300000 | gzip -c | gzip -dc | wc -c"; echo pipe-rc=$?', 300000],
];
const runs = [];
for (const s of (process.env.SCEN || 'patched,stock,pipe').split(',')) {
  if (s === 'patched') runs.push(await scenario('patched SDK channels (M17)', '', apk, BASES.patched));
  if (s === 'stock') runs.push(await scenario(`stock SDK channels (${STOCK_REF})`, '', apk, BASES.stock));
  if (s === 'pipe') runs.push(await scenario('patched: WASM gzip pipe', '', pipe, BASES.patched));
}

// ---- report ----
const md = [`### M17 zero-copy SDK channels [${TAG} ${runs.find((r) => r.ver)?.ver || '?'}], ?mem=384 unless named, PSS MB (smaps_rollup), one job`, ''];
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
let fail = false;
const v = {};
md.push(`#### M17 acceptance: PSS step of apk add python3, patched vs stock SDK channels [${TAG}]`, '', '| run | PSS idle | PSS after apk add | **Δ apk add** | apk add ms | PSS after python3 + rest | python3 ok |', '|---|---|---|---|---|---|---|');
for (const r of runs.filter((x) => /SDK channels/.test(x.name))) {
  const idle = r.rows[0], a = r.rows.find((x) => /apk add/.test(x.stage)), last = r.rows[r.rows.length - 1], o = r.outs || {};
  const ok = /wpy-ok/.test(o[apk[1][0]] || '');
  v[/^stock/.test(r.name) ? 'stock' : 'patched'] = { d: a && idle ? a.ps.total - idle.ps.total : null, ok };
  md.push(`| ${r.name} | ${idle ? idle.ps.total : '-'} | ${a ? a.ps.total : '-'} | **${a && idle ? '+' + (a.ps.total - idle.ps.total) : '-'}** | ${a ? a.ms : '-'} | ${last ? last.ps.total : '-'} | ${ok ? 'yes' : 'NO'} |`);
}
if (v.patched) {
  md.push('', `Δ apk add: stock ${v.stock ? '+' + v.stock.d : '-'} -> patched **+${v.patched.d}** MB (target <= +220) [${TAG}]; stock files served ${stockServed} time(s)`);
  if (!v.patched.ok || (v.stock && !v.stock.ok)) { fail = true; md.push('', 'FAIL: python3 did not run'); }
}
const pr = runs.find((r) => /pipe/.test(r.name));
if (pr) {
  const o = (pr.outs || {})[pipe[1][0]], rc = o ? +(/pipe-rc=(\d+)/.exec(o) || [0, -1])[1] : null, n = o ? (/^\s*(\d+)\s*$/m.exec(o) || [0, '?'])[1] : '?';
  const st = pr.rows.find((x) => /^pipe/.test(x.stage));
  md.push('', `WASM gzip pipe (patched): ${o == null ? 'TIMEOUT (test)' : rc === 124 ? '**HANGS** (timeout 240 s)' : rc === 0 ? `**no hang**: ${n} bytes, ${st ? st.ms : '?'} ms` : `rc ${rc}, out ${JSON.stringify(o.trim().slice(-120))}`} (expected 1988895 bytes) [${TAG}]`);
}
md.push('');
md.push(`All numbers [${TAG}]; WebKit on Linux is not iPad Safari.`);
const out = md.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
for (const x of servers) x.close();
process.exit(!fail && runs.some((r) => r.rows.length > 3) ? 0 : 1);
