// M18: where does the time go in a WebAssembly program start and in a pipe between programs on the unkernel engine (measure only, no engine change).
// ONE process, one browser, runs in sequence: unkernel (?engine=unkernel), then InkSoC (?engine=inksoc) as the reference.
//  1. 30 starts of a trivial WebAssembly program (hand-assembled proc_exit(0) module, as M9) vs busybox /bin/true, ms per start; the Worker phases come from
//     outside: the test server serves unkernel.js with prof:true added to the serveInkWasi options (the file on disk is not touched), and the
//     page's "[inkwasi] name: setup .., inst .., ran .., calls N (x ms)" console lines are parsed (as M9).
//  2. 10 MB through `cat | wc -c`: WASM|WASM, WASM|busybox, busybox|WASM, busybox|busybox, MB/s (a 1 MB run first).
//  3. `gzip -c | gzip -dc | sha256sum` on 1 MB (and 64 KB) with both gzip as WASM, 120 s cap: does it hang; on a hang the guest's process states,
//     /proc/PID/wchan and /proc/PID/syscall of each side (63 = read, 64 = write on aarch64) say which side waits. Variants: one side busybox.
//  4. the same steps on InkSoC (busybox only: no WASM there).
// Times are measured inside the guest from /proc/uptime (10 ms steps; one timer for every case). Every number is [CI-Chromium] or [CI-WebKit].
// usage: node tests/m18-wasm-speed.mjs   (repo root; Playwright pinned in the workflow; BROWSER=webkit; ONLY=unkernel|inksoc; GITHUB_STEP_SUMMARY gets the tables)
import { chromium, webkit } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd();
let patched = 0;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (u.pathname === '/unkernel.js') { // test only: Worker phase marks on (opts.prof of serveInkWasi); the file on disk stays as it is
    const s = fs.readFileSync(p, 'utf8'), a = '{ sid, wasiWorkerUrl';
    if (s.split(a).length !== 2) { res.writeHead(500); res.end('patch text not found once'); console.log('PATCH TEXT NOT FOUND in unkernel.js'); return; }
    patched++;
    const b = Buffer.from(s.replace(a, () => '{ prof: true, sid, wasiWorkerUrl'));
    res.writeHead(200, { ...h, 'content-length': b.length }); res.end(b); return;
  }
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(8118);
const BASE = 'http://localhost:8118/index.html';
const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const say = (s) => console.log(s);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const med = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
const f1 = (v) => (v == null || !Number.isFinite(v) ? 'n/a' : v.toFixed(1));
const f2 = (v) => (v == null || !Number.isFinite(v) ? 'n/a' : v.toFixed(2));
const OUT = [];
const md = (...l) => { OUT.push(...l); };

// a WASI module that only calls proc_exit(0): the floor of a WebAssembly start (hand-assembled, as M9)
const T_ = (s) => [s.length, ...Buffer.from(s)];
const tiny = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 8, 2, 0x60, 1, 0x7f, 0, 0x60, 0, 0, 2, 36, 1, ...T_('wasi_snapshot_preview1'), ...T_('proc_exit'), 0, 0,
  3, 2, 1, 1, 5, 3, 1, 0, 1, 7, 19, 2, ...T_('memory'), 2, 0, ...T_('_start'), 0, 1, 10, 8, 1, 6, 0, 0x41, 0, 0x10, 0, 0x0b]);
const TINY_PRINTF = [...tiny].map((b) => '\\' + b.toString(8).padStart(3, '0')).join('');

async function page(browser, url, profs) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  p.on('console', (m) => { const t = m.text(); if (profs && /^\[inkwasi\] .* calls \d+ \(/.test(t)) profs.push(t.slice(10)); });
  const text = () => p.evaluate(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n'; return s; }).then(strip);
  const until = async (re, ms, quiet) => { const t0 = Date.now(); for (;;) { const s = await text(); if (re.test(s)) return s; if (Date.now() - t0 > ms) { if (!quiet) say('---- terminal ----\n' + s.slice(-2000)); return null; } await p.waitForTimeout(250); } };
  const send = (t) => p.evaluate((t) => send(t), t);
  const t0 = Date.now();
  await p.goto(url);
  await p.evaluate(() => { if (!w) $('start').click(); });
  return { ctx, p, text, until, send, t0 };
}

// one shell command, wait for its end marker; returns the terminal text (M18 lines are parsed by the callers)
let seq = 0;
async function sh(t, cmd, cap = 60000) {
  const id = ++seq;
  await t.p.evaluate(() => term.clear());
  await t.send(`${cmd}; echo M18E${id}$((1+1))\r`);
  const s = await t.until(new RegExp(`M18E${id}2\\s*\\n`), cap, true);
  return s;
}
const lines = (s, label) => [...(s || '').matchAll(/M18\|([\w-]+)\|(-?\d+)\|(.*?)\s*$/gm)].filter((m) => !label || m[1] === label).map((m) => ({ label: m[1], ms: +m[2], extra: m[3] }));
const first = (s, label) => lines(s, label)[0];

// a command in the background (a hang cannot stop the test): resolves with its M18 line or null at the cap
async function bg(t, label, script, cap, diag) {
  const id = ++seq;
  await t.p.evaluate(() => term.clear());
  await t.send(`( ${script} ) & echo; echo M18B${id}$((1+1))\r`);
  const t0 = Date.now(); let s;
  for (;;) {
    s = await t.text();
    const r = lines(s, label)[0];
    if (r) return { ...r, hung: false };
    if (Date.now() - t0 > cap) break;
    await t.p.waitForTimeout(500);
  }
  const o = { label, ms: -1, extra: '', hung: true };
  if (diag) o.diag = await diag(t);
  return o;
}

// guest process states of the programs of a pipeline (comm, state, wchan, syscall number: 63 read / 64 write on aarch64)
async function procs(t) {
  const s = await sh(t, 'for p in /proc/[0-9]*; do n=$(cat $p/comm 2>/dev/null); case "$n" in gzip*|cat|wc|coreutils|sha256sum|busybox|sh|inkwasi*|wtrue*) echo "M18P|${p#/proc/}|$n|$(cut -d" " -f3 $p/stat 2>/dev/null)|$(cat $p/wchan 2>/dev/null)|$(cut -d" " -f1 $p/syscall 2>/dev/null)";; esac; done', 30000);
  const ik = await t.p.evaluate(() => (window.__uk && window.__uk.inkwasi ? JSON.stringify(window.__uk.inkwasi) : 'none')).catch(() => 'err');
  return { procs: [...(s || '').matchAll(/^M18P\|(\d+)\|([^|]*)\|([^|]*)\|([^|]*)\|(.*?)\s*$/gm)].map((m) => `${m[2]}[${m[1]}] state ${m[3]} wchan ${m[4] || '-'} syscall ${m[5] || '-'}`), inkwasi: ik };
}

const MSFN = 'ms(){ read u _ </proc/uptime; echo ${u%.*}${u#*.}0; }'; // ms of guest uptime (10 ms steps): busybox date on unkernel has no %N
async function guestSetup(t, wasm) {
  await sh(t, MSFN);
  const o = await sh(t, 'echo "M18|date|$(ms)|$(cut -d\" \" -f1 /proc/uptime)"; echo "M18|bb|0|$(/bin/busybox | head -n 1 | cut -c1-40)"; echo "M18|arch|0|$(uname -m) $(id -u)"; head -c 10485760 /dev/zero > /tmp/10m; head -c 1048576 /dev/zero > /tmp/1mz; head -c 1048576 /dev/urandom > /tmp/1m; head -c 65536 /dev/urandom > /tmp/64k; ls -l /tmp/10m /tmp/1m /tmp/64k | wc -l', 120000);
  say(`[${TAG}] guest: ` + JSON.stringify(lines(o).map((x) => x.label + ' ' + x.ms + ' ' + x.extra)));
  if (wasm) {
    await sh(t, `printf '${TINY_PRINTF}' > /root/wtrue; chmod +x /root/wtrue`, 30000);
    const r = await sh(t, '/root/wtrue; echo "M18|wtrue|$?|ran"', 60000);
    say(`[${TAG}] wtrue first run: ` + JSON.stringify(lines(r)));
  }
}

const cmpStart = async (t, label, cmd, n = 30) => { // n starts of cmd in one loop; ms per start
  const s = await sh(t, `i=0; s=$(ms); while [ $i -lt ${n} ]; do ${cmd}; i=$((i+1)); done; e=$(ms); echo "M18|${label}|$((e-s))|n=${n}"`, 300000);
  const r = first(s, label);
  return r ? r.ms / n : NaN;
};
const parseProf = (m) => {
  const o = {}, s = m.slice(m.indexOf(': ') + 2);
  for (const t of s.split(', ')) { const k = t.match(/^(\S+) ([\d.]+)$/); if (k) o[k[1].replace(/^mod:.*/, 'mod')] = +k[2]; }
  const c = s.match(/calls (\d+) \(([\d.]+) ms\)/); if (c) { o.calls = +c[1]; o.callMs = +c[2]; }
  return o;
};

async function startsSection(t, R, wasm, profs) {
  R.starts = {};
  const one = async (label, cmd) => { const s = await sh(t, `s=$(ms); ${cmd}; e=$(ms); echo "M18|${label}|$((e-s))|rc"`, 120000); return first(s, label)?.ms ?? NaN; };
  if (wasm) {
    R.starts.wasmFirst = await one('wfirst', '/root/wtrue');
    const p0 = profs.length, w0 = await t.p.evaluate(() => (window.__wprof || []).length);
    R.starts.wasm = await cmpStart(t, 'w30', '/root/wtrue');
    await t.p.waitForTimeout(1500);
    const wp = await t.p.evaluate((n) => JSON.stringify((window.__wprof || []).slice(n)), w0).then(JSON.parse, () => []);
    R.starts.wprofN = wp.length; R.starts.wprofSample = wp[0] || null; R.starts.consoleProfs = profs.length - p0;
    const pairs = new Map();
    for (const e of wp) {
      const ev = [...(e.page || []).map((x) => ['page ' + x[0], x[1]]), ...(e.worker || []).map((x) => ['worker ' + x[0], x[1]])].sort((a, b) => a[1] - b[1]);
      for (let i = 1; i < ev.length; i++) { const k = ev[i - 1][0] + ' -> ' + ev[i][0]; if (!pairs.has(k)) pairs.set(k, []); pairs.get(k).push(ev[i][1] - ev[i - 1][1]); }
    }
    R.starts.phases = [...pairs].map(([k, v]) => [k, med(v), v.length]);
    const mine = profs.slice(p0).filter((m) => /wtrue/.test(m)).map(parseProf);
    const d = (w, a, b) => (w[a] != null && w[b] != null ? w[a] - w[b] : undefined);
    const col = (fn) => med(mine.map(fn).filter((x) => x != null && Number.isFinite(x)));
    R.starts.prof = { n: mine.length, setup: col((w) => w.setup), mod: col((w) => d(w, 'mod', 'setup')), imports: col((w) => d(w, 'imports', 'mod')), inst: col((w) => d(w, 'inst', 'imports')),
      ran: col((w) => d(w, 'ran', 'inst')), calls: col((w) => w.calls), callMs: col((w) => w.callMs) };
    R.starts.wasm2 = await cmpStart(t, 'w30b', '/root/wtrue');
  }
  R.starts.bb = await cmpStart(t, 'b30', '/bin/true');
  R.starts.bb2 = await cmpStart(t, 'b30b', '/bin/true');
  say(`[${TAG}] ${R.eng} starts ms: ` + JSON.stringify(R.starts));
}

const PIPES = (wasm) => [
  ['bb|bb', '/bin/busybox cat', '/bin/busybox wc'],
  ...(wasm ? [['wasm|wasm', 'coreutils cat', '/usr/local/bin/wc'], ['wasm|bb', 'coreutils cat', '/bin/busybox wc'], ['bb|wasm', '/bin/busybox cat', '/usr/local/bin/wc']] : []),
];
async function pipesSection(t, R, wasm) {
  R.pipes = [];
  for (const [name, A, B] of PIPES(wasm)) {
    for (const [mb, file, cap] of [[1, '/tmp/1mz', 120000], [10, '/tmp/10m', 240000]]) {
      const prev = R.pipes.find((x) => x.name === name && x.mb === 1);
      if (mb === 10 && prev && prev.ms > 40000) { R.pipes.push({ name, mb, skipped: `1 MB took ${prev.ms} ms: 10 MB skipped` }); continue; }
      const label = 'p' + R.pipes.length;
      const r = await bg(t, label, `s=$(ms); ${A} ${file} | ${B} -c > /tmp/o.txt; e=$(ms); echo "M18|${label}|$((e-s))|$(cat /tmp/o.txt)"`, cap, wasm ? procs : null);
      const row = { name, mb, ms: r.ms, hung: r.hung, bytes: r.extra, mbs: r.hung ? NaN : mb / (r.ms / 1000), diag: r.diag };
      R.pipes.push(row);
      say(`[${TAG}] ${R.eng} pipe ${name} ${mb} MB: ` + (r.hung ? 'HUNG/capped ' + cap + ' ms ' + JSON.stringify(r.diag || '') : `${r.ms} ms, ${f2(row.mbs)} MB/s, wc ${r.extra}`));
      if (r.hung) await sh(t, 'killall cat wc coreutils busybox 2>/dev/null; sleep 1; echo', 30000);
    }
  }
}

const GZ_CASES = (wasm) => [
  ['bb|bb 1 MB', '/bin/busybox gzip', '/bin/busybox gzip', '/tmp/1m', 120000],
  ...(wasm ? [['wasm|wasm 64 KB', '/usr/local/bin/gzip', '/usr/local/bin/gzip', '/tmp/64k', 60000], ['wasm|wasm 1 MB', '/usr/local/bin/gzip', '/usr/local/bin/gzip', '/tmp/1m', 120000],
    ['wasm|bb 1 MB', '/usr/local/bin/gzip', '/bin/busybox gzip', '/tmp/1m', 60000], ['bb|wasm 1 MB', '/bin/busybox gzip', '/usr/local/bin/gzip', '/tmp/1m', 60000]] : []),
];
async function gzipSection(t, R, wasm) {
  R.gz = [];
  for (const [name, A, B, file, cap] of GZ_CASES(wasm)) {
    const label = 'g' + R.gz.length;
    const ref = (await sh(t, `/bin/busybox sha256sum ${file} | cut -c1-16`, 60000) || '').split('\n').map((x) => x.trim()).find((x) => /^[0-9a-f]{16}$/.test(x)) || '?';
    const r = await bg(t, label, `s=$(ms); ${A} -c ${file} | ${B} -dc | /bin/busybox sha256sum > /tmp/g.txt 2>&1; e=$(ms); echo "M18|${label}|$((e-s))|$(cut -c1-16 /tmp/g.txt)"`, cap, wasm ? procs : null);
    const row = { name, ms: r.ms, hung: r.hung, ok: !r.hung && r.extra === ref, hash: r.extra, ref, diag: r.diag };
    R.gz.push(row);
    say(`[${TAG}] ${R.eng} gzip ${name}: ` + (r.hung ? 'HUNG (cap ' + cap + ' ms) ' + JSON.stringify(r.diag || '') : `${r.ms} ms, hash ${row.ok ? 'equal' : r.extra + ' vs ' + ref}`));
    if (r.hung) await sh(t, 'killall gzip sha256sum busybox 2>/dev/null; sleep 1; echo', 30000);
  }
}

async function runEngine(browser, eng) {
  const R = { eng, boot: -1 };
  const wasm = eng === 'unkernel', profs = [];
  try {
    const t = await page(browser, BASE + (wasm ? '?engine=unkernel&wasiprof=1' : '?engine=inksoc'), profs);
    if (wasm) {
      const ok = await t.until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000);
      R.boot = ok ? Date.now() - t.t0 : -1;
      if (!ok) throw new Error('no prompt');
      const ready = await t.p.waitForFunction(() => window.__uk && window.__uk.wasi !== 'starting', null, { timeout: 120000 }).then(() => true, () => false);
      if (!ready || (await t.p.evaluate(() => window.__uk.wasi)) !== 'ready') throw new Error('WebAssembly catalog not ready');
      R.isolated = await t.p.evaluate(() => !!self.crossOriginIsolated);
      say(`[${TAG}] unkernel boot ${R.boot} ms, crossOriginIsolated ${R.isolated}, prof-patched unkernel.js served ${patched}x`);
      await t.send('apk add gzip coreutils 2>&1 | tail -n 3; head -c 4 /usr/local/bin/gzip | /bin/busybox od -An -tx1 | sed "s/^/gzip-magic/"; ls -l /usr/local/bin/gzip /usr/local/bin/wc | wc -l; echo apk-$((1+1))\r');
      const a = await t.until(/^apk-2\s*$/m, 300000);
      if (!a) throw new Error('apk add gzip coreutils');
      const mg = await sh(t, 'echo "M18|magic|0|$(head -c 4 /usr/local/bin/gzip | /bin/busybox od -An -tx1)"; echo "M18|wc|0|$(head -c 4 /usr/local/bin/wc | /bin/busybox od -An -tx1)"', 30000);
      R.gzipMagic = (first(mg, 'magic') || {}).extra || '?';
      R.wcMagic = (first(mg, 'wc') || {}).extra || '?';
      say(`[${TAG}] after apk add: gzip starts ${R.gzipMagic}, wc starts ${R.wcMagic} (00 61 73 6d = WebAssembly)`);
    } else {
      if (!(await t.until(/New UNIX username/, 120000))) throw new Error('InkSoC did not start');
      R.boot = Date.now() - t.t0;
      await t.send('tester\r'); await t.until(/New password/, 30000);
      await t.send('pw1\r'); await t.until(/Retype/, 30000);
      await t.send('pw1\r');
      if (!(await t.until(/tester@inksoc/, 60000))) throw new Error('InkSoC shell');
      say(`[${TAG}] InkSoC user prompt ${R.boot} ms`);
    }
    await guestSetup(t, wasm);
    await startsSection(t, R, wasm, profs).catch((e) => { say('ERROR starts ' + (e && e.stack || e)); R.errStarts = String(e); });
    await pipesSection(t, R, wasm).catch((e) => { say('ERROR pipes ' + (e && e.stack || e)); R.errPipes = String(e); });
    await gzipSection(t, R, wasm).catch((e) => { say('ERROR gzip ' + (e && e.stack || e)); R.errGz = String(e); });
    await t.ctx.close();
  } catch (e) { say('ERROR ' + eng + ' ' + (e && e.stack || e)); R.err = String(e && e.message || e); }
  return R;
}

const only = process.env.ONLY ? process.env.ONLY.split(',') : ['unkernel', 'inksoc'];
const browser = await (WK ? webkit : chromium).launch();
const ver = browser.version();
say(TAG + ' ' + ver);
const runs = [];
for (const e of only) runs.push(await runEngine(browser, e));
await browser.close().catch(() => {});

// ---- report ----
const uk = runs.find((r) => r.eng === 'unkernel'), is = runs.find((r) => r.eng === 'inksoc');
md(`### M18 WASM start cost and pipe speed [${TAG} ${ver}], one job, in sequence`, '');
md(`boot: unkernel ${uk?.boot ?? '-'} ms, InkSoC ${is?.boot ?? '-'} ms; crossOriginIsolated (unkernel page): ${uk?.isolated}; gzip after apk add starts with bytes: ${uk?.gzipMagic ?? '-'}, wc: ${uk?.wcMagic ?? '-'} (00 61 73 6d = WebAssembly)`, '');
md(`#### 1. Start of a program, ms per start (30 starts in a loop, guest timer) [${TAG}]`, '', '| engine | program | first start | ms per start (30) | again (30) |', '|---|---|---|---|---|');
if (uk?.starts) md(`| unkernel | trivial WASM (proc_exit) | ${f1(uk.starts.wasmFirst)} | ${f1(uk.starts.wasm)} | ${f1(uk.starts.wasm2)} |`);
for (const r of [uk, is]) if (r?.starts) md(`| ${r.eng} | busybox /bin/true | - | ${f1(r.starts.bb)} | ${f1(r.starts.bb2)} |`);
if (uk?.starts?.phases?.length) {
  md('', `Phases of a WASM start, median ms over ${uk.starts.wprofN} starts (page and Worker timestamps of the page's own \`?wasiprof=1\` collector, consecutive events; total per start ${f1(uk.starts.wasm)} ms) [${TAG}]:`, '', '| from -> to | ms | n |', '|---|---|---|', ...uk.starts.phases.map(([k, v, n]) => `| ${k} | ${f1(v)} | ${n} |`));
  if (uk.starts.wprofSample) md('', 'sample __wprof entry: `' + JSON.stringify(uk.starts.wprofSample).slice(0, 700) + '`');
} else if (uk?.starts) md('', `no __wprof phases (entries ${uk.starts.wprofN}, console prof lines ${uk.starts.consoleProfs})`);
if (uk?.starts?.prof && uk.starts.prof.n) {
  const p = uk.starts.prof, tot = uk.starts.wasm;
  md('', `Worker phases of the WASM start (median of ${p.n} starts, ms, from the \`[inkwasi]\` prof lines of the patched-on prof option) [${TAG}]:`, '', '| phase | ms |', '|---|---|',
    `| Worker: start message -> wasi.js setup | ${f1(p.setup)} |`, `| Worker: module lookup | ${f1(p.mod)} |`, `| Worker: build imports | ${f1(p.imports)} |`, `| Worker: WebAssembly.Instance (instantiate) | ${f1(p.inst)} |`,
    `| Worker: _start (program, bridge calls inside it: ${f1(p.calls)} calls, ${f1(p.callMs)} ms) | ${f1(p.ran)} |`,
    `| everything else per start (guest fork+exec+binfmt+vsock, page serve, Worker hand-over): total ${f1(tot)} minus the Worker phases | ${f1(tot - (p.setup + p.mod + p.imports + p.inst + p.ran))} |`);
}
md('', `#### 2. Pipe \`cat FILE | wc -c\` (MB/s, higher is better) [${TAG}]`, '', '| engine | cat | wc | MB | ms | MB/s | wc output ok | note |', '|---|---|---|---|---|---|---|---|');
for (const r of [uk, is]) for (const x of r?.pipes || []) {
  const [a, b] = (x.name || '').split('|');
  md(`| ${r.eng} | ${a} | ${b} | ${x.mb} | ${x.skipped ? '-' : x.hung ? 'cap' : x.ms} | ${f2(x.mbs)} | ${x.skipped || x.hung ? '-' : String(x.bytes) === String(x.mb * 1048576) ? 'yes' : 'NO ' + x.bytes} | ${x.skipped || (x.hung ? 'HUNG: ' + JSON.stringify(x.diag || '') : '')} |`);
}
md('', `#### 3. \`gzip -c FILE | gzip -dc | sha256sum\` (busybox sha256sum; cap 120 s on the 1 MB WASM|WASM case, 60 s on the others) [${TAG}]`, '', '| engine | gzip -c | gzip -dc | ms | hash = file hash | note |', '|---|---|---|---|---|---|');
for (const r of [uk, is]) for (const x of r?.gz || []) md(`| ${r.eng} | ${x.name.split('|')[0]} | ${x.name.split('|')[1]} | ${x.hung ? 'HUNG (cap)' : x.ms} | ${x.hung ? '-' : x.ok ? 'yes' : 'NO ' + x.hash + ' vs ' + x.ref} | ${x.hung ? JSON.stringify(x.diag || '') : ''} |`);
const errs = runs.filter((r) => r.err || r.errStarts || r.errPipes || r.errGz).map((r) => `${r.eng}: ${r.err || r.errStarts || r.errPipes || r.errGz}`);
if (errs.length) md('', 'ERRORS: ' + errs.join('; '));
md('', `All numbers [${TAG}]; measure only, no engine change. Times are guest wall time (/proc/uptime, 10 ms steps), one timer for every case.`);
const out = OUT.join('\n');
say(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
say('RESULT_JSON ' + JSON.stringify(runs));
srv.close();
process.exit(uk && !uk.err ? 0 : 1);
