// Item SOAK (owner 22/12, for FULL-CHECK): a long session of mixed use in one page, checking for hangs, leaks and data loss.
// Rounds repeat for SOAK_MIN minutes:
//   C compile + run, python, git commit, pipes, background jobs, a 32 MiB disk write (its sha256 kept in a ledger; every kept
//   file is read back from the disk each round, caches dropped), swap pressure every 3rd round, a Vulkan window every 4th
//   round (VK=1), and at RELOAD_AT (fractions of the run) a page reload while a write loop runs, after which every ledger
//   file, the git repo and the shell must be intact.
// Hang: a command over its time limit, or a page whose main thread does not answer (every page call has its own limit).
// Leak: per page load (a reload starts a new heap), last vs first quarter: the page's JS heap after a GC (Chromium), the guest's
//   MemAvailable, and from the 2nd quarter on (the guest's RAM fills up first) the browser's whole memory (PSS of all its
//   processes: worker, WebAssembly and GPU memory too). A segment under SEG_MIN rounds is reported, not judged.
// Before the rounds the detectors are tested on faults made on purpose ("self-check" lines).
// usage: BROWSER=webkit|chromium EXTRA='&kwemu=ldarc=0' VK=1 SOAK_MIN=40 node tests/soak.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { webkit, chromium } = await import(process.env.PW || 'playwright');

const WK = process.env.BROWSER === 'webkit', TAG = WK ? 'CI-WebKit' : 'CI-Chromium';
const SOAK_MIN = +(process.env.SOAK_MIN || 40), VK = process.env.VK === '1', EXTRA = process.env.EXTRA || '';
const RELOAD_AT = (process.env.RELOAD_AT || '0.35,0.7').split(',').map(Number);
// SOAK-BISECT: '&soakskip=disk,python,...' in EXTRA leaves those steps out of each round (to find which one grows browser memory)
const SKIP = new Set(((EXTRA.match(/soakskip=([\w,]+)/) || [])[1] || '').split(',').filter(Boolean));
const LEAK_X = +(process.env.LEAK_X || 1.5), SEG_MIN = 8;
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/', TSK_PASS = '1x00000000000000000000BB';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
const root = process.cwd(), PORT = 8193;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(p).size, h = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else { res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(p).pipe(res); }
}).listen(PORT);

const URL0 = `http://localhost:${PORT}/index.html?engine=unkernel&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}${VK ? '&vk=1&wl=1' : ''}${EXTRA}`;
const PROMPT = /Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m;
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const say = (s) => console.log(s);
const fails = [], hangs = [], counts = {};
const check = (name, c, info = '') => { counts[name] = counts[name] || { ok: 0, fail: 0 }; counts[name][c ? 'ok' : 'fail']++; if (!c) { fails.push(`${name}: ${info}`.slice(0, 300)); say(`FAIL ${name}: ${info}`.slice(0, 400)); } return c; };
const b64 = (s) => Buffer.from(s).toString('base64');

// the programs, sent as base64 (no shell quoting)
const C_SRC = '#include <stdio.h>\nint main(void){long s=0;for(long i=0;i<3000000;i++)s+=i%7;printf("C=%ld\\n",s);return 0;}\n';
let C_WANT = 0; for (let i = 0; i < 3000000; i++) C_WANT += i % 7;
const PY_SRC = [
  'import hashlib, random, sys',
  'r = random.Random(int(sys.argv[1])); d = bytes(r.getrandbits(8) for _ in range(200000))',
  'open(sys.argv[2], "wb").write(d); print("PY=" + hashlib.sha256(d).hexdigest())', ''].join('\n');
const SWAP_SRC = [ // allocate MiB in 16 MiB chunks, touching every page, then free
  'import sys', 'n = int(sys.argv[1]); a = []',
  'for i in range(n // 16):', '    b = bytearray(16 << 20)', '    for j in range(0, len(b), 4096): b[j] = 1', '    a.append(b)',
  'print("SW=" + str(len(a) * 16))', ''].join('\n');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (pr, ms, what) => { let t; return Promise.race([pr, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ': no answer in ' + ms + ' ms')), ms); })]).finally(() => clearTimeout(t)); };
let ctx = null, p = null, k = 0, cdp = null, crashed = false, row = 0;
const ev = (fn, arg, ms = 10000) => within(p.evaluate(fn, arg), ms, 'page'); // a frozen page must not freeze this test
const text = (ms) => ev(() => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (!l) continue; s += (l.isWrapped ? '' : '\n') + l.translateToString(true); } return s; }, null, ms).then(strip);
const until = async (re, ms) => { const end = Date.now() + ms; for (;;) { let s = ''; try { s = await text(Math.max(500, Math.min(10000, end - Date.now()))); } catch (e) {} if (re.test(s)) return s; if (crashed || Date.now() > end) return null; await sleep(250); } };
// run a command; null = it did not finish within ms, or the page did not answer (a hang)
const sh = async (name, cmd, ms = 120000) => {
  if (crashed) throw new Error('the page crashed');
  if (row >= 3) throw new Error('3 hangs in a row');
  const id = 'k' + (++k), t0 = Date.now(); let s = null, why = 'no end';
  try {
    if (!SKIP.has('noclear')) await ev(() => term.clear(), null, Math.min(ms, 10000)); await sleep(150);
    await ev((t) => send(t), `${cmd}; echo ${id}""-END\r`, Math.min(ms, 10000));
    s = await until(new RegExp('(?:^|\\n)' + id + '-END\\s*(?:\\n|$)'), ms);
  } catch (e) { why = String(e.message || e).slice(0, 120); }
  if (s === null) {
    row++; hangs.push(`${name} (> ${Math.round(ms / 1000)} s, ${why})`); say(`HANG ${name}: ${why} within ${Math.round(ms / 1000)} s`);
    await ev(() => send('\x03')).catch(() => {}); await sleep(2000); return null;
  }
  row = 0;
  return { s, ms: Date.now() - t0, v: (key) => { const m = [...s.matchAll(new RegExp(key + '=([^\\s$]\\S*)', 'g'))]; return m.length ? m[m.length - 1][1] : undefined; } };
};
const boot = async (how) => {
  const t0 = Date.now();
  if (how === 'reload') await p.reload(); else await p.goto(URL0);
  await ev(() => { if (!w) $('start').click(); }).catch(() => {});
  const s = await until(PROMPT, 300000);
  if (s) await sleep(3000);
  if (s) say(`data disk after ${how}: ${/already open in another tab/.test(s) ? 'IN MEMORY (another tab holds the lock)' : 'saved disk'}`);
  return s ? Date.now() - t0 : null;
};
const put = async (file, src) => sh('put ' + file, `echo ${b64(src)} | base64 -d > ${file} && echo PUT=ok`, 30000);

const ledger = new Map(); // file -> sha256, files that were synced
const mem = []; // per round: { t, seg (page load), heap, avail, pss }
// read files back from the disk (page cache dropped): [[file, wanted, got]] of the ones that are not as written; null = hang
const badFiles = async (why, want) => {
  const r = await sh('verify ' + why, `cd ~/soak && sync && echo 3 > /proc/sys/vm/drop_caches && echo DROP=ok; sha256sum ${[...want.keys()].join(' ')} 2>&1 | sed 's/^/H=/' ; cd`, 180000);
  if (!r) return null;
  check('caches dropped before a read back', r.v('DROP') === 'ok', r.s.trim().slice(-120));
  return [...want].filter(([f, sha]) => !r.s.includes(`H=${sha}  ${f}`)).map(([f, sha]) => [f, sha, (r.s.match(new RegExp('H=([0-9a-f]{64})\\s+' + f.replace('.', '\\.'))) || [])[1] || 'missing']);
};
const verifyLedger = async (why) => {
  if (!ledger.size) return;
  const bad = await badFiles(why, ledger); if (!bad) return;
  for (const f of ledger.keys()) { const b = bad.find((x) => x[0] === f); check('data kept (' + why + ')', !b, b ? `${f}: want ${b[1].slice(0, 12)}, got ${b[2].slice(0, 12)}` : ''); }
};
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
// the memory rules on one page load's rounds: a list of what leaked ([] = nothing)
const leaksOf = (seg) => {
  const q = Math.max(1, Math.floor(seg.length / 4)), at = (key, i) => med(seg.slice(i * q, (i + 1) * q).map((m) => m[key])), last = (key) => med(seg.slice(-q).map((m) => m[key])), out = [];
  if (seg.length < SEG_MIN) return out;
  const h1 = at('heap', 0), h4 = last('heap'), a1 = at('avail', 0), a4 = last('avail'), p2 = at('pss', 1), p4 = last('pss');
  if (h1 && h4 && h4 > h1 * LEAK_X && h4 - h1 > 32) out.push(`page heap ${Math.round(h1)} -> ${Math.round(h4)} MiB`); // and over 32 MiB: small heaps double on noise
  if (a1 && a4 && a1 - a4 > Math.max(64, a1 * 0.1)) out.push(`guest MemAvailable ${Math.round(a1)} -> ${Math.round(a4)} MiB`);
  if (p2 && p4 && p4 - p2 > Math.max(256, p2 * 0.1)) out.push(`browser memory ${Math.round(p2)} -> ${Math.round(p4)} MiB`);
  return out;
};
const heapNow = async () => { // MiB after a GC: without it the reading swings 26-204 MiB
  if (cdp) await within(cdp.send('HeapProfiler.collectGarbage'), 20000, 'gc').catch(() => {});
  return ev(() => performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null).catch(() => null);
};
// Chromium's live documents after that GC: more than 1 = the page before the reload is still held (item MEM-RELOAD)
const docsNow = async () => { if (!cdp) return null; try { await within(cdp.send('Performance.enable'), 10000, 'cdp'); return (await within(cdp.send('Performance.getMetrics'), 10000, 'cdp')).metrics.find((x) => x.name === 'Documents').value; } catch (e) { return null; } };
// SOAK-BISECT: the browser's memory split by process and kind (anon / file / shmem), MiB
const pssKinds = () => {
  try {
    const kids = new Map();
    for (const d of fs.readdirSync('/proc')) if (/^\d+$/.test(d)) try { const pp = fs.readFileSync(`/proc/${d}/stat`, 'utf8').replace(/^.*\) /, '').split(' ')[1]; kids.set(pp, [...(kids.get(pp) || []), d]); } catch (e) {}
    const out = {}; const todo = [...(kids.get(String(process.pid)) || [])];
    while (todo.length) { const d = todo.pop(); todo.push(...(kids.get(d) || [])); try { const r = fs.readFileSync(`/proc/${d}/smaps_rollup`, 'utf8'), n = fs.readFileSync(`/proc/${d}/comm`, 'utf8').trim(); const g = (k) => +((new RegExp('^' + k + ':\\s+(\\d+)', 'm').exec(r)) || [0, 0])[1] / 1024; const o = (out[n] ??= [0, 0, 0]); o[0] += g('Pss_Anon'); o[1] += g('Pss_File'); o[2] += g('Pss_Shmem'); } catch (e) {} }
    return Object.entries(out).filter(([, v]) => v[0] + v[1] + v[2] > 20).map(([n, v]) => `${n} a${Math.round(v[0])}/f${Math.round(v[1])}/s${Math.round(v[2])}`).join(', ');
  } catch (e) { return 'err'; }
};
const pssNow = () => { // MiB, all processes under this one (the browser); null when /proc cannot say
  try {
    const kids = new Map();
    for (const d of fs.readdirSync('/proc')) if (/^\d+$/.test(d)) try { const pp = fs.readFileSync(`/proc/${d}/stat`, 'utf8').replace(/^.*\) /, '').split(' ')[1]; kids.set(pp, [...(kids.get(pp) || []), d]); } catch (e) {}
    let kb = 0; const todo = [...(kids.get(String(process.pid)) || [])];
    while (todo.length) { const d = todo.pop(); todo.push(...(kids.get(d) || [])); try { kb += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${d}/smaps_rollup`, 'utf8')) || [0, 0])[1]; } catch (e) {} }
    return kb ? kb / 1024 : null;
  } catch (e) { return null; }
};
// /tmp/kwvk-error.txt without its date headers: any other line is an error
const vkErrLines = (t) => t.split('\n').map((l) => l.trim()).filter((l) => l && !/^===== \d{4}-\d\d-\d\dT[\d:.]+Z =====$/.test(l));

const selfCheck = async () => {
  const self1 = (name, c, info) => check('self-check: ' + name, c, info);
  // hang: a command over its limit, then a page whose main thread is blocked
  let n = hangs.length, r = await sh('(on purpose) sleep 60', 'sleep 60', 3000);
  self1('a stuck command is a hang', r === null && hangs.length === n + 1, 'not seen'); hangs.length = n; row = 0;
  await ev(() => { setTimeout(() => { const e = Date.now() + 12000; while (Date.now() < e); }, 50); }); await sleep(200);
  const t0 = Date.now(); r = await sh('(on purpose) frozen page', 'true', 3000);
  self1('a frozen page is a hang', r === null && hangs.length === n + 1, `not seen, ${Date.now() - t0} ms`); hangs.length = n; row = 0;
  await sleep(6000);
  r = await sh('after the self-check', 'echo P=$((6*7))', 30000); self1('the shell answers again', r && r.v('P') === '42', 'no');
  // data: one changed byte, and a file that is gone
  r = await sh('self data', "cd ~/soak && for i in 1 2 3; do head -c 1048576 /dev/urandom > s$i.bin; done; sync; sha256sum s1.bin s2.bin s3.bin | sed 's/  s\\(.\\).bin//;s/^/=/' | awk '{print \"X\" NR $0}'; cd");
  const want = new Map([1, 2, 3].map((i) => [`s${i}.bin`, (r && r.v('X' + i)) || '?']));
  let bad = await badFiles('self (intact)', want); self1('intact files pass', bad && bad.length === 0, JSON.stringify(bad));
  await sh('self damage', "cd ~/soak && b=$(od -An -tu1 -j500000 -N1 s1.bin) && printf \"\\\\$(printf %03o $(( (b + 1) % 256 )))\" | dd of=s1.bin bs=1 seek=500000 conv=notrunc 2>/dev/null; rm s2.bin; cd");
  bad = await badFiles('self (damaged)', want);
  self1('one changed byte and a lost file are seen', bad && bad.map((b) => b[0] + ':' + (b[2] === 'missing' ? 'missing' : 'changed')).join() === 's1.bin:changed,s2.bin:missing', JSON.stringify(bad));
  await sh('self clean', 'rm -f ~/soak/s[123].bin');
  // leak: the two readings see memory held on purpose; the rules on made-up series
  if (cdp) {
    const h0 = await heapNow(); await ev(() => { window.__leak = []; for (let i = 0; i < 48; i++) window.__leak.push(new Array(131072).fill(i + 0.5)); }); // 48 x 1 MiB of doubles
    const h1 = await heapNow(); await ev(() => { window.__leak = null; }); const h2 = await heapNow();
    self1('the heap reading sees 48 MiB held, then let go', h1 - h0 > 40 && h1 - h2 > 40, `${h0} -> ${h1} -> ${h2} MiB`);
  }
  const p0 = pssNow(); await ev(() => { window.__leak = new Uint8Array(192 << 20).fill(7); }); const p1 = pssNow(); await ev(() => { window.__leak = null; });
  self1('the browser memory reading sees 192 MiB outside the JS heap', p1 - p0 > 150, `${p0} -> ${p1} MiB`);
  const ser = (o) => Array.from({ length: 16 }, (_, i) => ({ heap: 20 + (i % 3), avail: 970 - (i % 5), pss: (i < 3 ? 900 : 1900) + (i % 4) * 10, ...o(i) }));
  const got = [ser(() => ({})), ser((i) => ({ heap: 20 + i * 4 })), ser((i) => ({ avail: 970 - i * 12 })), ser((i) => ({ pss: 1900 + i * 40 }))].map((x) => leaksOf(x).length).join();
  self1('the leak rules: steady no, growing heap / guest / browser yes', got === '0,1,1,1', got);
  const hd = '===== 2026-12-22T01:38:29.209Z =====\n';
  const vk = ['', hd, hd + '[page] Failed to compile the shader source\n', hd + '[host] vk: renderer ready on google swiftshader (89 ms)\n'].map((x) => vkErrLines(x).length).join();
  self1('the kwvk error file: any line but the date header fails', vk === '0,0,1,1', vk);
};

let round = 0, reloads = 0, bootMs = [], probeMs = [], pageErrs = [], vkBad = [], leaving = false;
try {
  ctx = await (WK ? webkit : chromium).launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'soak-')), { headless: process.env.HEADED !== '1', viewport: { width: 1200, height: 800 },
    ...(WK ? {} : { args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info'] }) });
  p = ctx.pages()[0] || await ctx.newPage();
  if (!WK) cdp = await ctx.newCDPSession(p).catch(() => null);
  p.on('pageerror', (e) => { pageErrs.push(String(e).slice(0, 200)); say('[page error] ' + String(e).slice(0, 200)); });
  p.on('crash', () => { crashed = true; say('[page crashed]'); });
  p.on('console', (m) => { const t = m.text(); if (/^\[(host|vk)\] .*(lost|no renderer|error|fail)/i.test(t)) { say('[vk console] ' + t.slice(0, 300)); if (!leaving) vkBad.push(t.slice(0, 200)); } });
  p.on('dialog', (d) => d.accept().catch(() => {}));
  // SOAK-BISECT micro (EXTRA has 'micro=1'): no engine; a Worker does n OPFS sync-handle calls of 64 KiB in 6 ways, the
  // browser's memory read after each (workers kept alive, so whatever they keep stays counted)
  if (/micro=1/.test(EXTRA)) {
    await p.goto(URL0); await sleep(3000);
    const code = `onmessage = async ({ data: { variant, n } }) => {
      if (!self.h) {
        const root = await navigator.storage.getDirectory();
        const fh = await root.getFileHandle('micro-' + variant + '.bin', { create: true });
        self.h = await fh.createSyncAccessHandle();
        const z = new Uint8Array(1 << 20); for (let i = 0; i < 64; i++) self.h.write(z, { at: i << 20 }); self.h.flush();
        const shared = variant.endsWith('shared');
        self.mem = new WebAssembly.Memory(shared ? { initial: 2048, maximum: 4096, shared: true } : { initial: 2048, maximum: 4096 });
        new Uint8Array(self.mem.buffer).fill(1); self.plain = new Uint8Array(65536);
      }
      const h = self.h, mem = self.mem, plain = self.plain, t0 = performance.now();
      for (let i = 0; i < n; i++) {
        const at = (i * 65536) % (64 << 20);
        if (variant.startsWith('views')) { const u8 = new Uint8Array(mem.buffer); u8.subarray(at, at + 65536)[0] = i; }
        else if (variant.startsWith('readplain')) h.read(plain, { at });
        else if (variant.startsWith('readview')) { const u8 = new Uint8Array(mem.buffer); h.read(u8.subarray(at, at + 65536), { at }); }
        else if (variant.startsWith('writeview')) { const u8 = new Uint8Array(mem.buffer); h.write(u8.subarray(at, at + 65536), { at }); }
      }
      postMessage({ ms: Math.round(performance.now() - t0), iso: self.crossOriginIsolated });
    };`;
    const N = 200000, rows = [];
    let base = pssNow(); say(`micro: browser ${Math.round(base)} MiB before, crossOriginIsolated ${await ev(() => self.crossOriginIsolated)}`);
    for (const v of ['views-plain', 'readplain-plain', 'readview-plain', 'readview-shared', 'writeview-shared']) {
      const steps = [];
      for (let b = 0; b < 6; b++) {
        const r = await within(p.evaluate(([c, v, n, b]) => new Promise((res) => { if (!b) { self.__w = new Worker(URL.createObjectURL(new Blob([c]))); (self.__mw ??= []).push(self.__w); } const w = self.__w; w.onmessage = (e) => res(e.data); w.onerror = (e) => res({ err: String(e.message) }); w.postMessage({ variant: v, n }); }), [code, v, N, b]), 600000, v).catch((e) => ({ err: String(e.message || e) }));
        await sleep(3000); const now = pssNow(); steps.push(Math.round(now - base) + (r.err ? ' ERR ' + r.err : '')); base = now;
      }
      rows.push(`${v}: 6 x ${N} calls, browser MiB added per batch: ${steps.join(' / ')} (first batch includes the 128 MiB memory)`); say('micro ' + rows.at(-1));
    }
    console.log('=== SUMMARY ===\n' + rows.join('\n') + '\nRESULT OK (micro)'); await ctx.close().catch(() => {}); process.exit(0);
  }
  const b0 = await boot('goto'); bootMs.push(b0);
  if (!check('boot', !!b0, 'no prompt')) throw new Error('no boot');
  const pk = 'python3 git gcc musl-dev' + (VK ? ' vulkan-loader vulkan-tools' : '');
  const add = await sh('apk add', `for i in 1 2 3 4 5; do apk add -q ${pk} > /tmp/apk.txt 2>&1 && break; tail -2 /tmp/apk.txt; sleep 5; done; command -v python3 gcc git && echo APK=ok`, 2400000);
  if (!check('apk add', add && add.v('APK') === 'ok', add ? add.s.trim().split('\n').slice(-3).join(' | ') : 'hang')) throw new Error('apk add failed');
  await sh('setup', 'rm -rf ~/soak; mkdir -p ~/soak/repo && cd ~/soak/repo && git init -q && git config user.email s@x && git config user.name soak && echo 0 > log && git add log && git commit -qm r0 && cd && echo SET=ok');
  await put('~/soak/t.c', C_SRC); await put('~/soak/g.py', PY_SRC); await put('~/soak/sw.py', SWAP_SRC);
  await selfCheck();
  const memTotal = +((await sh('mem', "awk '/MemTotal|SwapTotal/{print $1 $2}' /proc/meminfo | sed 's/:/=/'"))?.v('MemTotal') || 0) / 1024;
  const t0 = Date.now(), end = t0 + SOAK_MIN * 60000;
  const reloadAt = RELOAD_AT.map((f) => t0 + f * SOAK_MIN * 60000);
  while (Date.now() < end) {
    round++;
    // 'idle': the page is left alone 3 s per round; 'poll': the test only reads the terminal text every 250 ms for 3 s (as it does while a command runs)
    if (SKIP.has('idle')) await sleep(3000);
    if (SKIP.has('poll')) { const pe = Date.now() + 3000; while (Date.now() < pe) { await text(5000).catch(() => {}); await sleep(250); } }
    // 'exec': 20 runs of /bin/true per round (each one a new process), with nothing else
    // 'rootread': caches dropped, then big files of the read-only system image (not /data) read again: the block path without OPFS
    if (SKIP.has('rootread')) { const rr = await sh('root read', 'sync; echo 3 > /proc/sys/vm/drop_caches; echo RB=$(find /usr -xdev -type f -size +200k 2>/dev/null | head -300 | xargs cat 2>/dev/null | wc -c)', 300000); check('root read', rr && +rr.v('RB') > 0, rr ? rr.s.slice(-80) : 'hang'); if (round < 3 && rr) say('root read bytes: ' + rr.v('RB')); }
    if (SKIP.has('exec')) { const x = await sh('exec', 'i=0; while [ $i -lt 20 ]; do /bin/true; i=$((i+1)); done; echo X=$i', 60000); check('exec', x && x.v('X') === '20', x ? x.s.slice(-80) : 'hang'); }
    if (SKIP.has('inpage')) { // 20 commands driven inside the page: no test-side evaluate per command
      const n = await ev(async () => { let ok = 0; for (let i = 0; i < 20; i++) { const id = 'q' + Date.now() + 'x' + i; term.clear(); send(`echo ${id}""-END\r`); const t0 = Date.now(); while (Date.now() - t0 < 10000) { await new Promise((r) => setTimeout(r, 50)); const b = term.buffer.active; let f = false; for (let j = 0; j < b.length; j++) { const l = b.getLine(j); if (l && l.translateToString(true).trim() === id + '-END') { f = true; break; } } if (f) { ok++; break; } } } return ok; }, null, 300000).catch(() => -1);
      check('in-page commands', n === 20, 'answered ' + n + ' of 20');
    }
    if (SKIP.has('evals')) { for (let i = 0; i < 20; i++) { await text(5000).catch(() => {}); await sleep(50); } } // 20 test-side reads, no command
    if (!SKIP.has('probe')) {
    const pr = await sh('probe', (SKIP.has('bigout') ? 'seq 1 3000 | tr "\\n" " "; echo; ' : '') + (SKIP.has('bigin') ? ': ' + 'x'.repeat(3000) + '; ' : '') + 'echo P=$((6*7))', 30000);
    if (check('shell answers', pr && pr.v('P') === '42', pr ? pr.s.slice(-80) : 'hang')) probeMs.push(pr.ms);
    }
    if (!SKIP.has('compile')) {
    const c = await sh('compile', 'cd ~/soak && gcc -O1 -o t t.c && ./t; cd', 300000);
    check('C compile + run', c && +c.v('C') === C_WANT, c ? c.s.trim().slice(-120) : 'hang');
    }
    if (!SKIP.has('python')) {
    const py = await sh('python', `cd ~/soak && python3 g.py ${round} p${round % 4}.bin && sha256sum p${round % 4}.bin | sed 's/^/S=/'; cd`, 300000);
    check('python', py && py.v('PY') && py.v('PY') === py.v('S'), py ? py.s.trim().slice(-160) : 'hang');
    }
    if (!SKIP.has('git')) {
    const g = await sh('git', `cd ~/soak/repo && echo ${round} >> log && git add -A && git commit -qm r${round} && echo G=$(git rev-list --count HEAD); cd`, 120000);
    check('git commit', g && +g.v('G') === round + 1, g ? g.s.trim().slice(-120) : 'hang');
    }
    if (!SKIP.has('pipes')) {
    const pi = await sh('pipes', "seq 1 200000 | awk '{s+=$1} END{print \"S=\" s}'; seq 1 50000 | sort -rn | head -1 | sed 's/^/M=/'", 120000);
    check('pipes', pi && pi.v('S') === '20000100000' && pi.v('M') === '50000', pi ? pi.s.trim().slice(-120) : 'hang');
    }
    if (!SKIP.has('bg')) {
    const bg = await sh('background jobs', `cd ~/soak; rm -f bg gz; (sleep 2; echo b${round} > bg) & (cat p*.bin | gzip -1 | wc -c > gz) & wait; echo BG=$(cat bg) Z=$(cat gz); cd`, 120000);
    check('background jobs', bg && bg.v('BG') === 'b' + round && +bg.v('Z') > 0, bg ? bg.s.trim().slice(-120) : 'hang');
    }
    if (!SKIP.has('disk')) {
    // 'nowrite': the 4 files are written once, then only read back; 'noverify': written, never read back
    if (!SKIP.has('nowrite') || ledger.size < 4) {
    const f = `d${round % 4}.bin`; ledger.delete(f);
    const d = await sh('disk write', `cd ~/soak && dd if=/dev/urandom of=${f} bs=1M count=32 2>/dev/null && sync && sha256sum ${f} | sed 's/^/D=/'; cd`, 600000);
    if (check('disk write', d && /^[0-9a-f]{64}$/.test(d.v('D') || ''), d ? d.s.trim().slice(-120) : 'hang')) ledger.set(f, d.v('D'));
    }
    if (!SKIP.has('noverify')) await verifyLedger('each round');
    }
    if (round % 3 === 0 && !SKIP.has('swap')) {
      const mb = Math.max(64, Math.round(memTotal * 1.1));
      const sw = await sh('swap pressure', `cd ~/soak && python3 sw.py ${mb}; echo RC=$?; cd`, 900000);
      check('swap pressure', sw && (sw.v('SW') || sw.v('RC') === '137'), sw ? `${mb} MiB: ${sw.s.trim().slice(-120)}` : 'hang'); // 137 = OOM-killed: allowed, not a hang
    }
    if (VK && round % 4 === 0) {
      // the file is read and then removed (not removed before the run): a message that arrives late is seen by the next run
      const c0 = await ev(() => self.__inkWl ? self.__inkWl.stats.commits : 0).catch(() => 0);
      const v = await sh('vk app', 'timeout 15 wland vkcube > /tmp/vk.txt 2>&1; echo V=$?; tail -2 /tmp/vk.txt; cat /tmp/kwvk-error.txt 2>/dev/null | cut -c1-400 | head -200 | sed "s/^/VK""F|/"; rm -f /tmp/kwvk-error.txt', 120000);
      const c1 = await ev(() => self.__inkWl ? self.__inkWl.stats.commits : 0).catch(() => 0);
      const file = v ? [...v.s.matchAll(/(?:^|\n)VKF\|([^\n]*)/g)].map((m) => m[1]) : [], errs = vkErrLines(file.join('\n'));
      say(`vk round ${round}: exit ${v ? v.v('V') : 'hang'}, ${c1 - c0} frames, kwvk-error.txt ${file.length ? file.length + ' lines, ' + errs.length + ' after the header' : 'absent'}`);
      for (const l of file.slice(0, 40)) say('  kwvk-error.txt | ' + l);
      check('vk app runs (exit 0, or 124/143 = stopped by timeout)', v && ['0', '124', '143'].includes(v.v('V')), v ? v.s.trim().slice(-300) : 'hang');
      check('vk app draws (over 20 frames)', c1 - c0 > 20, `${c1 - c0} frames`);
      check('vk app: no error in kwvk-error.txt', v && !errs.length, v ? errs.filter((l) => /error/i.test(l)).concat(errs).slice(0, 3).join(' / ') : 'hang');
    }
    const heap = await heapNow(), docs = await docsNow(), pss = pssNow();
    const av = SKIP.has('probe') || SKIP.has('nomem') ? null : await sh('meminfo', "awk '/MemAvailable/{print \"A=\" $2}' /proc/meminfo", 30000);
    mem.push({ t: Math.round((Date.now() - t0) / 1000), seg: reloads, heap, docs, pss, avail: av ? +av.v('A') / 1024 : null });
    const js = await ev(() => { try { const v = window.__uk && window.__uk.vm, j = v && (v.jitStatsAll ? v.jitStatsAll() : v.stats && (v.stats() || {}).jit); return j ? ['compiled', 'live', 'freed', 'collected', 'retained', 'maxRetained', 'gcNudges', 'refused', 'bytes'].map((k) => k + '=' + Math.round(j[k])).join(' ') : 'none'; } catch (e) { return 'err ' + e.message; } }).catch(() => 'page');
    say(`jit round ${round}: ${js}`);
    const os = await ev(() => { if (!self.__osL) { self.__osL = 1; try { new BroadcastChannel('uk-opfs-stats').onmessage = (e) => { self.__opfsStat = e.data; }; } catch (e) {} } return JSON.stringify(self.__opfsStat || null); }).catch(() => 'page');
    say(`opfs round ${round}: ${os}`);
    if (round % 10 === 1) say(`kinds round ${round}: ${pssKinds()}`);
    say(`round ${round} at ${Math.round((Date.now() - t0) / 60000)} min: heap ${heap ? Math.round(heap) + ' MiB' : '-'}, browser ${pss ? Math.round(pss) + ' MiB' : '-'}, guest MemAvailable ${mem.at(-1).avail ? Math.round(mem.at(-1).avail) + ' MiB' : '-'}, fails ${fails.length}, hangs ${hangs.length}`);
    if (reloadAt.length && Date.now() >= reloadAt[0]) {
      reloadAt.shift(); reloads++;
      // a loop of 256 MiB writes ($HOME: the shell does not expand of=~), checked to be running right before the reload
      const wr = await sh('start the write', 'cat /proc/sys/kernel/random/boot_id | sed "s/^/B=/"; { while :; do dd if=/dev/zero of=$HOME/soak/rw.bin bs=1M count=256 2>/dev/null; done; } & WP=$!; sleep 3; kill -0 $WP && echo RW=$(stat -c %s $HOME/soak/rw.bin)', 60000);
      check('a write runs when the page reloads', wr && +wr.v('RW') > 0, wr ? wr.s.trim().slice(-160) : 'hang');
      leaving = true; const bm = await boot('reload'); leaving = false; bootMs.push(bm);
      if (!WK) cdp = await ctx.newCDPSession(p).catch(() => null);
      if (!check('boot after a reload mid-write', !!bm, 'no prompt')) throw new Error('no boot after reload');
      const id = await sh('boot id', 'cat /proc/sys/kernel/random/boot_id | sed "s/^/B=/"', 30000);
      check('the reload is a new boot', id && wr && id.v('B') && id.v('B') !== wr.v('B'), 'same boot_id: the data check would read a restored session');
      await verifyLedger('after reload');
      const gf = await sh('git fsck', 'cd ~/soak/repo && git fsck --no-progress > /dev/null 2>&1; echo F=$? G=$(git rev-list --count HEAD); cd', 300000);
      check('git intact after reload', gf && gf.v('F') === '0' && +gf.v('G') === round + 1, gf ? gf.s.trim().slice(-120) : 'hang');
      await sh('rm partial', 'rm -f ~/soak/rw.bin; echo RM=ok', 60000);
    }
  }
} catch (e) { fails.push('ERROR ' + String(e && e.message || e).slice(0, 200)); say('ERROR ' + e); }
check('no page errors', !pageErrs.length, pageErrs.slice(0, 3).join(' / '));
if (VK) check('no lost device or renderer error on the console', !vkBad.length, vkBad.slice(0, 3).join(' / '));
await within(ctx ? ctx.close() : Promise.resolve(), 30000, 'close').catch(() => {}); srv.close();

// memory per page load; the baseline of each load is printed too (growth from one load to the next)
const segs = [...new Set(mem.map((m) => m.seg))].map((i) => mem.filter((m) => m.seg === i)), leaks = segs.flatMap((s, i) => leaksOf(s).map((l) => `page load ${i + 1}: ${l}`));
const judged = segs.filter((s) => s.length >= SEG_MIN).length, qs = (s, key) => { const q = Math.max(1, Math.floor(s.length / 4)), f = (a) => { const x = med(a.map((m) => m[key])); return x == null ? '-' : Math.round(x); }; return `${f(s.slice(0, q))} / ${f(s.slice(q, 2 * q))} / ${f(s.slice(-q))}`; };
if (SOAK_MIN >= 20) check('a long run has page loads long enough for the leak rules', judged > 0, `0 of ${segs.length} with ${SEG_MIN} rounds`);
// a reload must give the old page's memory back (item MEM-RELOAD, tests/mem-reload.mjs): one live document at the end of every page
// load, and the lowest browser memory does not grow from the 2nd load on (the first reload may change the browser process, and
// the old process can keep one page for a while)
const floors = segs.map((s) => { const a = s.map((m) => m.pss).filter(Boolean); return a.length ? Math.round(Math.min(...a)) : null; }).filter(Boolean);
const kept = floors.length > 2 ? Math.round((floors.at(-1) - floors[1]) / (floors.length - 2)) : null, live = segs.map((s) => s.at(-1).docs);
if (reloads && live.some((d) => d != null)) check('one live document after every reload', live.every((d) => d === 1), live.join(' '));
if (kept !== null) check('reloads give the memory back (under 256 MiB more per reload)', kept < 256, `${floors.join(' / ')} MiB`);
const pass = fails.length === 0 && hangs.length === 0 && !leaks.length && round >= 3 && !crashed;
say('\n=== SUMMARY ===');
say(`[${TAG}${EXTRA ? ' ' + EXTRA : ''}${VK ? ' vk' : ''}] SOAK: ${pass ? 'OK' : 'FAIL'}: ${round} rounds in ${SOAK_MIN} min, ${reloads} reloads mid-write, ${fails.length} failed checks, ${hangs.length} hangs, ${leaks.length} leaks (smaller is better)`);
segs.forEach((s, i) => say(`memory, page load ${i + 1} (${s.length} rounds${s.length < SEG_MIN ? ', too few to judge' : ''}), MiB at 1st / 2nd / last quarter: page heap ${qs(s, 'heap')} | browser ${qs(s, 'pss')} | guest available ${qs(s, 'avail')}`));
say(`leak rules judged ${judged} of ${segs.length} page loads`);
if (floors.length > 1) say(`reloads: lowest browser memory of each page load ${floors.join(' / ')} MiB${kept === null ? '' : ` = ${kept} MiB more per reload from the 2nd load on (smaller is better)`}; live documents ${live.map((d) => d ?? '-').join(' ')}`);
for (const l of leaks) say(`LEAK ${l}`);
say(`boot ${bootMs.map((x) => x ? (x / 1000).toFixed(1) + ' s' : 'none').join(', ')} | shell answer median ${med(probeMs) ?? '-'} ms (smaller is better)`);
for (const [n, c] of Object.entries(counts)) say(`${c.fail ? 'FAIL' : 'OK  '} ${n}: ${c.ok}/${c.ok + c.fail}`);
for (const h of hangs) say(`HANG ${h}`);
for (const f of fails.slice(0, 20)) say(`FAIL ${f}`);
say(pass ? 'RESULT OK' : 'RESULT FAIL');
process.stdout.write('', () => process.exit(pass ? 0 : 1));
