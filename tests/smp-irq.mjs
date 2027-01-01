// Item SMP-IRQ (measuring only): does a plain load for the JIT's interrupt poll (tools/jit2/patches/0012) remove the cost
// the SMP build adds to one program (SMP-COST: S1 = the SMP kernel on 1 CPU ran gzip at 1.7x the time of W1 in WebKit)?
// Same-run A/B: the page's bundle (vendor/unkernel-jit2, with 0012) against main's (OLD_WASM, served for the old machines):
//   W1  1 CPU, UP kernel in a Worker (no atomics: 0012 does not change it)   W1b the same again (A/A: the method's noise)
//   S1  the SMP kernel on 1 CPU, new bundle    W4  4 CPUs, new bundle
//   S1o the SMP kernel on 1 CPU, main's bundle W4o 4 CPUs, main's bundle
// Per boot: time to the prompt, BusyBox awk, gzip -6 and sh loop (median of REPS), 7-Zip's benchmark -mmt1 (APK7 = folder
// with Alpine's aarch64 7zip, libgcc, libstdc++ .apk; optional), at 4 CPUs also 7zz -mmt4 and `bench --par 4`, and the
// interrupt check: a 2-instruction self-loop with no memory store (add x0, x0, #1; b .-4: the case where an engine could
// hoist the plain load) runs on the last CPU; its CPU must still take timer interrupts and a SIGSTOP from the shell (an IPI
// with 2+ CPUs) must stop it.
// Needs S1's ?ukarg (git apply tests/smp-irq/ukarg.patch, test-only). One browser at a time, rotating rounds.
// Usage: [BROWSER=webkit|chromium] [ROUNDS=6] [CONFIGS=W1,S1,W4,W1b,S1o,W4o] [REPS=2] [APK7=dir] [OLD_WASM=file]
//        node tests/smp-irq.mjs          Ends with === SUMMARY ===.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
Object.assign(TYPES, { '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.json': 'application/json' });
const root = process.cwd();
const COI = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'cross-origin',
};
const BUNDLE = '/vendor/unkernel-jit2/unkernel.wasm';
const OLD = process.env.OLD_WASM || '';
let serveOld = false; // the machine being booted wants main's bundle (one browser at a time, so one flag is enough)

function serve(req, res) {
  const u = new URL(req.url, 'http://x');
  let p = path.join(root, decodeURIComponent(u.pathname));
  if (u.pathname === BUNDLE && serveOld) p = path.resolve(OLD);
  if ((!p.startsWith(root) && p !== path.resolve(OLD)) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    res.writeHead(404, COI);
    res.end();
    return;
  }
  const size = fs.statSync(p).size;
  const type = TYPES[path.extname(p)] || 'application/octet-stream';
  const h = { ...COI, 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : size - +m[2];
    const b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  } else {
    res.writeHead(200, { ...h, 'content-length': size });
    fs.createReadStream(p).pipe(res);
  }
}
const PORT = +(process.env.PORT || 8139);
const srv = http.createServer(serve).listen(PORT);
const WK = process.env.BROWSER !== 'chromium';
const TAG = process.env.PLACE || (WK ? 'container-WebKit' : 'container-Chromium');
const Q = 'data=0&swap=0';
const ALL = {
  W1: { cpus: 1, q: `${Q}&ukworker=1` },
  W1b: { cpus: 1, q: `${Q}&ukworker=1` },
  S1: { cpus: 2, q: `${Q}&ukarg=nr_cpus=1` },
  W4: { cpus: 4, q: Q },
  S1o: { cpus: 2, q: `${Q}&ukarg=nr_cpus=1`, old: true },
  W4o: { cpus: 4, q: Q, old: true },
};
const want = (process.env.CONFIGS || 'W1,S1,W4,W1b,S1o,W4o').split(',');
const CONFIGS = want.filter((c) => ALL[c] && (!ALL[c].old || OLD));
const ROUNDS = +(process.env.ROUNDS || 6);
const REPS = +(process.env.REPS || 2);
const T0 = Date.now();
const say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const med = (a) => {
  const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!s.length) return NaN;
  return s.length % 2 ? s[(s.length - 1) >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const K = (k) => `"@""@${k}="`;
const num = (o, k) => +(new RegExp(`@@${k}=(-?\\d+)`).exec(o) || [0, NaN])[1];

// A static aarch64 ELF: entry 0x400078 = add x0, x0, #1; b .-4 (a self-loop that never stores to memory).
function spinElf() {
  const b = Buffer.alloc(128);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]).copy(b, 0);
  b.writeUInt16LE(2, 16); // ET_EXEC
  b.writeUInt16LE(183, 18); // EM_AARCH64
  b.writeUInt32LE(1, 20);
  b.writeBigUInt64LE(0x400078n, 24); // e_entry
  b.writeBigUInt64LE(64n, 32); // e_phoff
  b.writeUInt16LE(64, 52); // e_ehsize
  b.writeUInt16LE(56, 54); // e_phentsize
  b.writeUInt16LE(1, 56); // e_phnum
  b.writeUInt32LE(1, 64); // PT_LOAD
  b.writeUInt32LE(5, 68); // R + X
  b.writeBigUInt64LE(0x400000n, 80); // p_vaddr
  b.writeBigUInt64LE(0x400000n, 88); // p_paddr
  b.writeBigUInt64LE(128n, 96); // p_filesz
  b.writeBigUInt64LE(128n, 104); // p_memsz
  b.writeBigUInt64LE(0x1000n, 112); // p_align
  b.writeUInt32LE(0x91000400, 120); // add x0, x0, #1
  b.writeUInt32LE(0x17ffffff, 124); // b .-4
  return b.toString('base64');
}

// The page, its terminal and a shell command that returns what it printed.
async function open(ctx, c) {
  const p = ctx.pages()[0] || (await ctx.newPage());
  p.on('crash', () => say('[page crash]'));
  const lim = (pr, ms, what) =>
    Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(`no answer in ${ms} ms: ${what}`)), ms))]);
  const text = () =>
    lim(
      p.evaluate(() => {
        const b = term.buffer.active;
        let s = '';
        for (let i = 0; i < b.length; i++) s += `${b.getLine(i).translateToString(true)}\n`;
        return s;
      }),
      30000,
      'read the terminal',
    ).then(strip);
  const until = async (re, ms) => {
    const t0 = Date.now();
    for (;;) {
      const s = await text();
      if (re.test(s)) return s;
      if (Date.now() - t0 > ms) {
        say(`---- terminal ----\n${s.slice(-1500)}`);
        return null;
      }
      await p.waitForTimeout(150);
    }
  };
  let seq = 0;
  const sh = async (cmd, ms = 120000) => {
    const id = ++seq;
    await p.evaluate(() => term.clear());
    await p.evaluate((t) => send(t), `${cmd}; echo SIE${id}$((1+1))\r`);
    const s = await until(new RegExp(`^SIE${id}2\\s*$`, 'm'), ms);
    return s == null ? '' : s.slice(0, s.search(new RegExp(`^SIE${id}2`, 'm')));
  };
  await p.addInitScript((n) => {
    try {
      localStorage.setItem('uk-machine', JSON.stringify({ cpus: n }));
    } catch {}
  }, c.cpus);
  const t0 = Date.now();
  await lim(p.goto(`http://localhost:${PORT}/index.html?mem=1024&${c.q}`), 60000, 'load');
  await lim(
    p.evaluate(() => {
      if (!w) $('start').click();
    }),
    30000,
    'start',
  );
  if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
  const bootMs = Date.now() - t0;
  // the kernel brings the other CPUs up a moment after the prompt (unkernel's smp.md): wait for them
  const on = '"$(cat /sys/devices/system/cpu/online)" != "$(cat /sys/devices/system/cpu/present)"';
  await sh(`i=0; while [ $i -lt 100 ] && [ ${on} ]; do sleep 0.2; i=$((i+1)); done; sleep 1`, 60000);
  return { p, sh, bootMs };
}

const apks = process.env.APK7
  ? fs
      .readdirSync(process.env.APK7)
      .filter((x) => x.endsWith('.apk'))
      .map((f) => [f, fs.readFileSync(path.join(process.env.APK7, f))])
  : [];
async function install7z(p, sh) {
  for (const [f, b] of apks) {
    await p.evaluate(
      ([name, b64]) => {
        w.postMessage({ type: 'put', name, file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x') });
      },
      [`/tmp/apk7/${f}`, b.toString('base64')],
    );
    await sh(`while [ "$(wc -c < /tmp/apk7/${f} 2>/dev/null)" != ${b.length} ]; do sleep 0.2; done`, 120000);
  }
  if (apks.length)
    await sh('apk add --allow-untrusted --no-network /tmp/apk7/*.apk >/dev/null 2>&1; rm -rf /tmp/apk7', 300000);
}

// Single-task work in the guest's clock, median of REPS after a warm-up; at 4 CPUs the parallel work too.
async function work(sh, r) {
  await sh('busybox seq 1 1000000 > /tmp/sc.txt', 120000);
  const W = {
    awk: `busybox awk 'BEGIN{for(i=0;i<500000;i++)s+=i}'`,
    gzip: 'busybox gzip -6 -c /tmp/sc.txt > /dev/null',
    shloop: `busybox sh -c 'i=0; while [ $i -lt 60000 ]; do i=$((i+1)); done'`,
  };
  const up = 'cut -d" " -f1 /proc/uptime';
  const ms = `awk -v s=$s -v e=$e 'BEGIN{print int((e-s)*1000)}'`;
  const timed = async (cmd) => num(await sh(`s=$(${up}); ${cmd}; e=$(${up}); echo ${K('MS')}$(${ms})`, 600000), 'MS');
  for (const k of Object.keys(W)) await timed(W[k]);
  const t = {};
  for (let i = 0; i < REPS; i++) for (const k of Object.keys(W)) (t[k] = t[k] || []).push(await timed(W[k]));
  for (const k of Object.keys(W)) r[k] = med(t[k]);
  const z = (n) => `7zz b 1 -md18 -mmt${n} | grep ^Tot: | awk '{print "@@Z=" $NF}'`;
  if (apks.length) r.z1 = num(await sh(z(1), 900000), 'Z');
  if (r.nproc < 4) return;
  if (apks.length) r.z4 = num(await sh(z(4), 900000), 'Z');
  // bench --par 4: the BusyBox rows (awk, gzip, sort), tenths of a ms for 4 copies at once, summed (smaller = better)
  const o = await sh('BENCH_INSTALL=0 bench --par 4 | grep "^PAR " | grep "ver=busybox"', 900000);
  const tn = [...o.matchAll(/ tn=(\d+) speedup10=(\d+)/g)];
  r.parTn = tn.length === 3 ? tn.reduce((s, m) => s + +m[1], 0) : NaN;
  r.parSp = tn.length === 3 ? tn.reduce((s, m) => s + +m[2], 0) / 30 : NaN;
}

// The interrupt check: the store-free self-loop on the last CPU for 3 s, then SIGSTOP from the shell.
async function irqCheck(sh, r) {
  await sh(`echo ${spinElf()} | base64 -d > /tmp/spin; chmod +x /tmp/spin`, 30000);
  const col = `awk -v c=$c 'NR>1 && $(c+2) ~ /^[0-9]+$/ {s+=$(c+2)} END{print s+0}' /proc/interrupts`;
  const res = `awk -v c=$c '/Resched/ {print $(c+2)}' /proc/interrupts`;
  const up = `awk '{print int($1*1000)}' /proc/uptime`;
  const o = await sh(
    [
      't=$(($(nproc)-1))',
      'if [ $t -gt 0 ] && command -v taskset >/dev/null; then taskset -c $t /tmp/spin & else /tmp/spin & fi; p=$!',
      "sleep 1; c=$(awk '{print $39}' /proc/$p/stat)",
      `a=$(${col}); ra=$(${res}); s=$(${up}); sleep 3; b=$(${col}); e=$(${up})`,
      `s2=$(${up}); kill -STOP $p; i=0`,
      `while [ "$(awk '{print $3}' /proc/$p/stat)" != T ] && [ $i -lt 2000 ]; do i=$((i+1)); done; e2=$(${up})`,
      `rb=$(${res}); kill -9 $p; wait $p 2>/dev/null`,
      `echo ${K('SCPU')}$c ${K('SIRQ')}$(( (b-a)*1000/(e-s) )) ${K('SSTOP')}$((e2-s2)) ${K('SRES')}$((\${rb:-0}-\${ra:-0}))`,
    ].join('; '),
    120000,
  );
  r.spinCpu = num(o, 'SCPU');
  r.spinIrqPerS = num(o, 'SIRQ');
  r.stopMs = num(o, 'SSTOP');
  r.reschedIpi = num(o, 'SRES');
  r.irqOk = r.spinIrqPerS >= 10 && r.stopMs >= 0 && r.stopMs < 1000;
}

const rows = [];
async function one(cfg, round) {
  const c = ALL[cfg];
  const r = { cfg, round };
  serveOld = !!c.old;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'si-'));
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(dir, {
    viewport: { width: 1200, height: 800 },
  });
  try {
    const { p, sh, bootMs } = await open(ctx, c);
    r.bootMs = bootMs;
    r.nproc = num(await sh(`echo ${K('NP')}$(grep -c ^processor /proc/cpuinfo)`), 'NP');
    await install7z(p, sh);
    await work(sh, r);
    await irqCheck(sh, r);
    say(`[${TAG}] r${round} ${cfg}: ${JSON.stringify(r)}`);
  } catch (e) {
    r.err = String(e?.message || e).slice(0, 200);
    say(`ERROR ${e?.stack || e}`);
  }
  rows.push(r);
  await ctx.close().catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
}

if (OLD && fs.readFileSync(OLD).equals(fs.readFileSync(path.join(root, BUNDLE)))) {
  console.log("=== SUMMARY ===\nSMP-IRQ OLD_WASM is the same bundle as the page's: nothing to compare\nRESULT FAIL");
  process.exit(1);
}
for (let round = 1; round <= ROUNDS; round++) {
  const k = (round - 1) % CONFIGS.length;
  for (const cfg of CONFIGS.slice(k).concat(CONFIGS.slice(0, k))) await one(cfg, round);
}

// Summary: medians over rounds. The cost of a machine = its time / W1's time - 1 (smaller = better).
const KEYS = ['bootMs', 'awk', 'gzip', 'shloop', 'z1', 'z4', 'parTn', 'parSp', 'spinIrqPerS', 'stopMs', 'reschedIpi'];
const M = {};
for (const cfg of CONFIGS) {
  const rs = rows.filter((r) => r.cfg === cfg && !r.err);
  M[cfg] = { n: rs.length, irqBad: rs.filter((r) => !r.irqOk).length };
  for (const k of KEYS) M[cfg][k] = med(rs.map((r) => r[k]));
}
const f = (x, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : '-');
const L = [
  `[${TAG}] SMP-IRQ, medians of ${ROUNDS} rotating rounds (REPS ${REPS}); ms: smaller = better; 7zz: bigger = better`,
];
L.push(
  '| machine | boots | boot | awk | gzip -6 | sh loop | 7zz -mmt1 | 7zz -mmt4 | bench --par 4 (sum tn) | par speedup |',
);
L.push('|---|---|---|---|---|---|---|---|---|---|');
for (const cfg of CONFIGS) {
  const m = M[cfg];
  const cells = [m.n, f(m.bootMs), f(m.awk), f(m.gzip), f(m.shloop), f(m.z1), f(m.z4), f(m.parTn / 10), f(m.parSp, 2)];
  L.push(`| ${cfg} | ${cells.join(' | ')} |`);
}
L.push('| machine | spinner CPU irq/s | SIGSTOP ms | resched IPIs | boots failing the check |');
L.push('|---|---|---|---|---|');
for (const cfg of CONFIGS) {
  const m = M[cfg];
  L.push(`| ${cfg} | ${f(m.spinIrqPerS)} | ${f(m.stopMs)} | ${f(m.reschedIpi)} | ${m.irqBad} |`);
}
const ref = M.W1;
const cost = (cfg, k) => (M[cfg] && ref ? M[cfg][k] / ref[k] - 1 : NaN);
const pc = (x) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%` : '?');
const V = [];
const verdict = (name, ok) => {
  V.push(ok);
  L.push(`[${TAG}] ${ok ? 'PASS' : 'FAIL'} ${name}`);
};
for (const [n, o] of [
  ['S1', 'S1o'],
  ['W4', 'W4o'],
])
  for (const k of ['gzip', 'shloop', 'awk']) {
    const a = cost(n, k);
    const b = cost(o, k);
    const line = `${n} ${k} cost vs W1 ${pc(a)}, ${o} ${pc(b)}`;
    if (k === 'awk') L.push(`[${TAG}] (report) ${line}`);
    else verdict(`${line} (halved or better: ${n} <= ${o} / 2)`, a <= b / 2);
  }
if (M.W4?.z4 && M.W4o?.z4)
  verdict(`7zz -mmt4 W4 ${f(M.W4.z4)} vs W4o ${f(M.W4o.z4)} (within 5%)`, M.W4.z4 >= 0.95 * M.W4o.z4);
if (M.W4 && M.W4o)
  verdict(
    `bench --par 4 W4 ${f(M.W4.parTn / 10)} vs W4o ${f(M.W4o.parTn / 10)} ms (within 5%)`,
    M.W4.parTn <= 1.05 * M.W4o.parTn,
  );
for (const [n, o] of [
  ['S1', 'S1o'],
  ['W4', 'W4o'],
])
  if (M[n] && M[o])
    verdict(`boot ${n} ${f(M[n].bootMs)} vs ${o} ${f(M[o].bootMs)} ms (within 10%)`, M[n].bootMs <= 1.1 * M[o].bootMs);
const bad = CONFIGS.reduce((s, cfg) => s + M[cfg].irqBad, 0);
verdict(
  `interrupt check: the store-free self-loop took timer interrupts and SIGSTOP in every boot (${bad} failed)`,
  bad === 0,
);
const errs = rows.filter((r) => r.err);
const aa =
  M.W1b && ref ? Math.max(...['awk', 'gzip', 'shloop'].map((k) => Math.abs(M.W1b[k] / ref[k] - 1) * 100)) : NaN;
L.push(`[${TAG}] A/A (W1b vs W1) largest gap ${f(aa, 1)}%; failed boots ${errs.length}`);
for (const r of errs) L.push(`[${TAG}]   ${r.cfg} r${r.round}: ${r.err}`);
L.push(`[${TAG}] SMP-IRQ VERDICT ${V.length && V.every(Boolean) ? 'PASS' : 'FAIL'}`);
L.push(`[${TAG}] RESULT ${errs.length || !ref ? 'FAIL' : 'OK'}`);
fs.writeFileSync('smp-irq-summary.txt', `${L.join('\n')}\n`);
fs.writeFileSync('smp-irq-rows.json', JSON.stringify(rows, null, 1));
console.log(`=== SUMMARY ===\n${L.join('\n')}`);
srv.close();
process.exit(errs.length ? 1 : 0);
