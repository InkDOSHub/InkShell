// Item SMP-COST (measuring only): why does one program run slower when Linux has more CPUs? Boots the page (COOP/COEP served)
// in rotating rounds over these machines and times single-task work in the guest's clock:
//   P1  1 CPU, kernel on the page thread (UP kernel)            ?data=0&swap=0
//   W1  1 CPU, kernel in a Web Worker (UP kernel)                ?data=0&swap=0&ukworker=1
//   W1b the same as W1 (A/A check: the noise of the method)
//   S1  the SMP kernel on 1 CPU (cpus 2, nr_cpus=1)              ?data=0&swap=0&ukarg=nr_cpus=1
//   W2  2 CPUs (SMP kernel, Workers)                             ?data=0&swap=0
//   W4  4 CPUs                                                   ?data=0&swap=0
// So W1-P1 = Workers vs page, S1-W1 = the SMP build itself (atomics, fences, shared memory), W4-S1 = the extra CPUs (idle
// threads, ticks, IPIs, placement). Per boot: BusyBox awk loop, BusyBox gzip -6, BusyBox sh loop (median of REPS), 7-Zip's
// benchmark -mmt1 (APK7 = folder with Alpine's aarch64 7zip, libgcc, libstdc++ .apk; optional), the browser's CPU time during
// the awk run and when idle, guest interrupts per CPU (timer, IPIs) when idle and during awk, the CPU the awk ran on and
// /proc/kwmove (task moves).
// Before every browser start: no other browser process and 1-minute load < 1.0 (machine shared with other agents).
// Usage: [BROWSER=webkit|chromium] [ROUNDS=6] [CONFIGS=P1,W1,S1,W2,W4,W1b] [REPS=2] [APK7=dir] node tests/smp-cost.mjs
// Ends with === SUMMARY ===.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.json': 'application/json',
};
const root = process.cwd();
const COI = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'cross-origin',
};
const PORT = +(process.env.PORT || 8137);
const srv = http
  .createServer((req, res) => {
    const u = new URL(req.url, 'http://x'),
      p = path.join(root, decodeURIComponent(u.pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404, COI);
      res.end();
      return;
    }
    const size = fs.statSync(p).size,
      h = {
        ...COI,
        'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const a = m[1] ? +m[1] : size - +m[2],
        b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
      fs.createReadStream(p, { start: a, end: b }).pipe(res);
    } else {
      res.writeHead(200, { ...h, 'content-length': size });
      fs.createReadStream(p).pipe(res);
    }
  })
  .listen(PORT);
const WK = process.env.BROWSER !== 'chromium';
const TAG = process.env.PLACE || (WK ? 'container-WebKit' : 'container-Chromium');
const Q = 'data=0&swap=0';
const ALL = {
  P1: { cpus: 1, q: Q },
  W1: { cpus: 1, q: Q + '&ukworker=1' },
  W1b: { cpus: 1, q: Q + '&ukworker=1' },
  S1: { cpus: 2, q: Q + '&ukarg=nr_cpus=1' },
  W2: { cpus: 2, q: Q },
  W4: { cpus: 4, q: Q },
};
const CONFIGS = (process.env.CONFIGS || 'P1,W1,S1,W2,W4,W1b').split(',').filter((c) => ALL[c]);
const ROUNDS = +(process.env.ROUNDS || 6);
const REPS = +(process.env.REPS || 2);
const T0 = Date.now(),
  say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const med = (a) => {
  const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const K = (k) => `"@""@${k}="`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BROWSERS = [
  'chrome',
  'chromium',
  'headless_shell',
  'WebKitWebProces',
  'WebKitNetworkPr',
  'MiniBrowser',
  'WPEWebProcess',
];
async function gate() {
  for (let n = 0; ; n++) {
    const busy = BROWSERS.filter((b) => {
      try {
        execFileSync('pgrep', ['-x', b], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    });
    const load = +fs.readFileSync('/proc/loadavg', 'utf8').split(' ')[0];
    if (!busy.length && load < 1.0) return load;
    if (n % 15 === 0) say(`gate: waiting (${busy.join(' ') || 'no browser'}, load ${load})`);
    await sleep(20000);
  }
}
function kids() {
  const par = new Map();
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
      par.set(+d, { ppid: +f[1], cpu: (+f[11] + +f[12]) / 100 });
    } catch {}
  }
  const want = new Set([process.pid]);
  let grew = true,
    cpu = 0;
  while (grew) {
    grew = false;
    for (const [pid, v] of par)
      if (!want.has(pid) && want.has(v.ppid)) {
        want.add(pid);
        cpu += v.cpu;
        grew = true;
      }
  }
  return cpu;
}

const rows = []; // { cfg, round, awk, gzip, shloop, z1, busyAwk, idleCpu, irqIdle, irqAwk, awkCpu, kwmove }
const apks = process.env.APK7
  ? fs
      .readdirSync(process.env.APK7)
      .filter((x) => x.endsWith('.apk'))
      .map((f) => [f, fs.readFileSync(path.join(process.env.APK7, f))])
  : [];

async function one(cfg, round) {
  const c = ALL[cfg],
    r = { cfg, round };
  const load = await gate();
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(
    fs.mkdtempSync(path.join(os.tmpdir(), 'sc-')),
    { viewport: { width: 1200, height: 800 } },
  );
  try {
    const p = ctx.pages()[0] || (await ctx.newPage());
    p.on('crash', () => say('[page crash]'));
    const lim = (pr, ms, what) =>
      Promise.race([
        pr,
        new Promise((_, rej) => setTimeout(() => rej(new Error('page did not answer in ' + ms + ' ms: ' + what)), ms)),
      ]);
    const text = () =>
      lim(
        p.evaluate(() => {
          const b = term.buffer.active;
          let s = '';
          for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n';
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
          say('---- terminal ----\n' + s.slice(-1500));
          return null;
        }
        await p.waitForTimeout(150);
      }
    };
    let seq = 0;
    const sh = async (cmd, ms = 120000) => {
      const id = ++seq;
      await p.evaluate(() => term.clear());
      // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
      await p.evaluate((t) => send(t), `${cmd}; echo SCE${id}$((1+1))\r`);
      const s = await until(new RegExp(`^SCE${id}2\\s*$`, 'm'), ms);
      return s == null ? '' : s.slice(0, s.search(new RegExp(`^SCE${id}2`, 'm')));
    };
    const num = (o, k) => +(new RegExp('@@' + k + '=(-?\\d+)').exec(o) || [0, NaN])[1];
    await p.addInitScript((n) => {
      try {
        localStorage.setItem('uk-machine', JSON.stringify({ cpus: n }));
      } catch (e) {}
    }, c.cpus);
    await lim(p.goto(`http://localhost:${PORT}/index.html?mem=1024&${c.q}`), 60000, 'load');
    await lim(
      p.evaluate(() => {
        if (!w) $('start').click();
      }),
      30000,
      'start',
    );
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
    // the kernel brings the other CPUs up a moment after the prompt (unkernel's smp.md: after the first idle): wait for them
    await sh(
      `i=0; while [ $i -lt 100 ] && [ "$(cat /sys/devices/system/cpu/online)" != "$(cat /sys/devices/system/cpu/present)" ]; do sleep 0.2; i=$((i+1)); done; sleep 1`,
      60000,
    );
    let o = await sh(
      `echo ${K('NP')}$(grep -c ^processor /proc/cpuinfo) ${K('ON')}$(cat /sys/devices/system/cpu/online)`,
    );
    r.nproc = num(o, 'NP');
    r.online = (/@@ON=(\S+)/.exec(o) || [])[1];
    for (const [f, b] of apks) {
      await p.evaluate(
        ([name, b64]) => {
          // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's engine (app.js)
          w.postMessage({
            type: 'put',
            name,
            file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x'),
          });
        },
        ['/tmp/apk7/' + f, b.toString('base64')],
      );
      await sh(`while [ "$(wc -c < /tmp/apk7/${f} 2>/dev/null)" != ${b.length} ]; do sleep 0.2; done`, 120000);
    }
    if (apks.length)
      await sh('apk add --allow-untrusted --no-network /tmp/apk7/*.apk >/dev/null 2>&1; rm -rf /tmp/apk7', 300000);
    await sh('busybox seq 1 1000000 > /tmp/sc.txt', 120000);
    const W = {
      awk: `busybox awk 'BEGIN{for(i=0;i<500000;i++)s+=i}'`,
      gzip: 'busybox gzip -6 -c /tmp/sc.txt > /dev/null',
      shloop: `busybox sh -c 'i=0; while [ $i -lt 60000 ]; do i=$((i+1)); done'`,
    };
    const timed = async (cmd) => {
      const t = await sh(
        `s=$(cut -d" " -f1 /proc/uptime); ${cmd}; e=$(cut -d" " -f1 /proc/uptime); echo ${K('MS')}$(awk -v s=$s -v e=$e 'BEGIN{print int((e-s)*1000)}')`,
        600000,
      );
      return num(t, 'MS');
    };
    for (const k of Object.keys(W)) await timed(W[k]); // warm-up
    const t = {};
    for (let i = 0; i < REPS; i++) for (const k of Object.keys(W)) (t[k] = t[k] || []).push(await timed(W[k]));
    for (const k of Object.keys(W)) r[k] = med(t[k]);
    if (apks.length) {
      o = await sh(`7zz b 1 -md18 -mmt1 | grep ^Tot: | awk '{print "@@Z=" $NF}'`, 900000);
      r.z1 = num(o, 'Z');
    }
    // the browser's CPU while one awk runs (s of host CPU per s of wall: 1.0 = one host core)
    const IRQ = `awk 'NR==1{n=NF;next} /LOC|IPI|Local|timer|Resched|Function|TLB|IRQ work|Timer/{s=0;for(i=2;i<=n+1;i++)s+=$i; printf "%s=%s ", $1 $2, s} {for(i=2;i<=n+1;i++)t+=$i} END{printf "ALL=%d", t}' /proc/interrupts`;
    const irqs = async () => {
      const x = await sh(`echo "@""@IRQ=$(${IRQ})"`, 60000);
      return (/@@IRQ=(.*)$/m.exec(x) || [])[1] || '';
    };
    const tot = (s) => +(/ALL=(\d+)/.exec(s) || [0, NaN])[1];
    const i0 = await irqs();
    let c0 = kids(),
      w0 = Date.now();
    o = await sh(
      `${W.awk} & a=$!; sleep 0.5; echo ${K('ACPU')}$(awk '{print $39}' /proc/$a/stat 2>/dev/null); wait $a`,
      600000,
    );
    r.busyAwk = (kids() - c0) / ((Date.now() - w0) / 1000);
    r.awkCpu = num(o, 'ACPU');
    const i1 = await irqs();
    r.irqAwkPerS = (tot(i1) - tot(i0)) / ((Date.now() - w0) / 1000);
    await sh('sync; sleep 3', 60000);
    const i2 = await irqs();
    c0 = kids();
    w0 = Date.now();
    await p.waitForTimeout(20000);
    r.idleCpu = (kids() - c0) / ((Date.now() - w0) / 1000);
    const i3 = await irqs();
    r.irqIdlePerS = (tot(i3) - tot(i2)) / ((Date.now() - w0) / 1000);
    r.irqIdle = i3;
    o = await sh(`echo "@""@MV=$(tr '\\n' ' ' < /proc/kwmove 2>/dev/null | head -c 300)"`, 30000);
    r.kwmove = ((/@@MV=(.*)$/m.exec(o) || [])[1] || '').trim();
    r.load = load;
    say(`[${TAG}] r${round} ${cfg}: ${JSON.stringify(r)}`);
  } catch (e) {
    r.err = String((e && e.message) || e).slice(0, 200);
    say('ERROR ' + ((e && e.stack) || e));
  }
  rows.push(r);
  await ctx.close().catch(() => {});
}
for (let round = 1; round <= ROUNDS; round++) {
  const k = (round - 1) % CONFIGS.length;
  const order = CONFIGS.slice(k).concat(CONFIGS.slice(0, k));
  for (const cfg of order) await one(cfg, round);
}
// summary: medians over rounds, % against W1 (smaller time = better)
const L = [];
const pct = (a, b) =>
  Number.isFinite(a) && Number.isFinite(b) && b ? `${a - b >= 0 ? '+' : ''}${((a / b - 1) * 100).toFixed(1)}%` : '?';
const by = {};
for (const r of rows) if (!r.err) (by[r.cfg] = by[r.cfg] || []).push(r);
const M = {};
for (const cfg of CONFIGS) {
  const rs = by[cfg] || [];
  M[cfg] = {};
  for (const k of ['awk', 'gzip', 'shloop', 'z1', 'busyAwk', 'idleCpu', 'irqIdlePerS', 'irqAwkPerS', 'awkCpu'])
    M[cfg][k] = med(rs.map((r) => r[k]));
  M[cfg].n = rs.length;
}
L.push(
  `[${TAG}] medians of ${ROUNDS} rotating rounds (REPS ${REPS} per boot); times ms, smaller = better; 7zz Tot rating, bigger = better`,
);
L.push(
  '| machine | boots | awk | gzip -6 | sh loop | 7zz -mmt1 | host CPU during 1 awk | host CPU idle | guest irq/s idle | guest irq/s awk |',
);
L.push('|---|---|---|---|---|---|---|---|---|---|');
const f = (x, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : '-');
for (const cfg of CONFIGS) {
  const m = M[cfg];
  L.push(
    `| ${cfg} | ${m.n} | ${f(m.awk)} | ${f(m.gzip)} | ${f(m.shloop)} | ${f(m.z1)} | ${f(m.busyAwk, 2)} | ${f(m.idleCpu, 3)} | ${f(m.irqIdlePerS)} | ${f(m.irqAwkPerS)} |`,
  );
}
const ref = M.W1;
if (ref)
  for (const cfg of CONFIGS)
    if (cfg !== 'W1')
      L.push(
        `[${TAG}] ${cfg} vs W1: awk ${pct(M[cfg].awk, ref.awk)}, gzip ${pct(M[cfg].gzip, ref.gzip)}, sh loop ${pct(M[cfg].shloop, ref.shloop)}, 7zz ${pct(ref.z1, M[cfg].z1)} (time-like)`,
      );
const errs = rows.filter((r) => r.err);
const aa =
  M.W1b && ref ? Math.max(...['awk', 'gzip', 'shloop'].map((k) => Math.abs(M.W1b[k] / ref[k] - 1) * 100)) : NaN;
L.push(
  `[${TAG}] A/A (W1b vs W1) largest gap ${f(aa, 1)}%; failed boots ${errs.length}${errs.length ? ': ' + errs.map((r) => r.cfg + ' ' + r.err).join('; ') : ''}`,
);
L.push(`[${TAG}] RESULT ${errs.length || !ref ? 'FAIL' : 'OK'}`);
fs.writeFileSync('smp-cost-summary.txt', L.join('\n') + '\n');
fs.writeFileSync('smp-cost-rows.json', JSON.stringify(rows, null, 1));
console.log('=== SUMMARY ===\n' + L.join('\n'));
srv.close();
process.exit(errs.length ? 1 : 0);
