// Item CORES-DEFAULT (owner 31/12): Linux gets this device's cores up to 4 by default (app/memory-plan.js DEF_CPUS); a saved
// choice is kept. This test boots the page (COOP/COEP served: cross-origin isolated, like the site and the Hub) and checks:
//   - the default start (no saved setting) has min(cores of this machine, 4) CPUs, a saved {cpus: 1} start has 1;
//   - per start (1, 2 and the default): boot ms, the browser's memory (PSS of every process under this test, peak), guest
//     MemAvailable, single-task times (BusyBox awk loop, BusyBox gzip -6, BusyBox sh loop; median of REPS, in the guest's
//     clock) and the parallel gain of N copies of BusyBox gzip -6 at once (speedup = N x t1 / tN);
//   - normal terminal use (a few everyday commands answer) and no crash of the page;
//   - idle: the browser's CPU time over IDLE_MIN minutes with Linux at the prompt (idle CPU threads must not spin).
// Every number carries the place label of the run (PLACE, default container-WebKit / container-Chromium).
// Usage (repository root): [BROWSER=webkit|chromium] [CONFIGS=1,2,def] [REPS=3] [IDLE_MIN=30] [IDLE1_MIN=10] [MEM=1024]
//   node tests/cores-default.mjs     -> ends with === SUMMARY === (OK/FAIL + numbers)
// The summary is also saved outside the repository: $RUNNER_TEMP (or os.tmpdir())/cores-default-summary.txt.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
const PORT = +(process.env.PORT || 8136);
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
const CONFIGS = (process.env.CONFIGS || '1,2,def').split(',');
const REPS = +(process.env.REPS || 3);
const IDLE_MIN = +(process.env.IDLE_MIN ?? 30);
const IDLE1_MIN = +(process.env.IDLE1_MIN ?? 10);
const MEM = process.env.MEM || '1024';
const HWC = os.cpus().length;
const T0 = Date.now(),
  say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[(s.length - 1) >> 1] : 0;
};
const K = (k) => `"@""@${k}="`; // the echoed command line never matches /@@KEY=/

/* the processes of this test's browser: every descendant of this Node process */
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
  const out = [],
    want = new Set([process.pid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, v] of par)
      if (!want.has(pid) && want.has(v.ppid)) {
        want.add(pid);
        out.push(pid);
        grew = true;
      }
  }
  return out.map((pid) => ({ pid, cpu: par.get(pid).cpu }));
}
const pssMb = () => {
  let kb = 0;
  for (const { pid } of kids())
    try {
      kb += +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')) || [0, 0])[1];
    } catch {}
  return Math.round(kb / 1024);
};
const cpuSec = () => kids().reduce((s, k) => s + k.cpu, 0);

const R = {};
let failures = [];
const dog = setTimeout(
  () => {
    failures.push('watchdog');
    finish();
  },
  (40 + IDLE_MIN + IDLE1_MIN + 25 * CONFIGS.length) * 60000,
);

/** The terminal of page p: lim (a time limit), until (text on the screen), sh (a command, its output). */
function tools(p) {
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
    await p.evaluate((t) => send(t), `${cmd}; echo CDE${id}$((1+1))\r`);
    const s = await until(new RegExp(`^CDE${id}2\\s*$`, 'm'), ms);
    return s == null ? '' : s.slice(0, s.search(new RegExp(`^CDE${id}2`, 'm')));
  };
  return { lim, until, sh };
}

const num = (o, k) => +(new RegExp('@@' + k + '=(\\d+)').exec(o) || [0, NaN])[1];

/** Single-task work (median of REPS, guest clock, ms) and N copies of gzip at once (N = the CPUs, at least 2). */
async function work(r, cfg, sh) {
  // single-task work, timed by the guest's clock (ms)
  await sh('busybox seq 1 1500000 > /tmp/cd.txt', 120000);
  const W = {
    awk: `busybox awk 'BEGIN{for(i=0;i<1000000;i++)s+=i}'`,
    gzip: 'busybox gzip -6 -c /tmp/cd.txt > /dev/null',
    shloop: `busybox sh -c 'i=0; while [ $i -lt 100000 ]; do i=$((i+1)); done'`,
  };
  const timed = async (cmd) => {
    const t = await sh(
      `s=$(cut -d" " -f1 /proc/uptime); ${cmd}; e=$(cut -d" " -f1 /proc/uptime); echo ${K('MS')}$(awk -v s=$s -v e=$e 'BEGIN{print int((e-s)*1000)}')`,
      600000,
    );
    return num(t, 'MS');
  };
  r.single = {};
  for (const k of Object.keys(W)) await timed(W[k]); // warm-up (JIT)
  for (let i = 0; i < REPS; i++)
    for (const k of Object.keys(W)) (r.single[k] = r.single[k] || []).push(await timed(W[k]));
  for (const k of Object.keys(W)) r.single[k] = med(r.single[k]);
  say(`[${TAG}] ${cfg}: single ${JSON.stringify(r.single)}`);
  // parallel: N copies of gzip at once (N = this start's CPUs, at least 2)
  const N = Math.max(2, r.nproc || 1);
  const par = [];
  for (let i = 0; i < Math.max(1, REPS - 1); i++)
    par.push(await timed(`for j in $(busybox seq ${N}); do ${W.gzip} & done; wait`));
  r.parN = N;
  r.parMs = med(par);
  r.speedup = r.single.gzip && r.parMs ? (N * r.single.gzip) / r.parMs : 0;
  say(`[${TAG}] ${cfg}: ${N} x gzip at once ${par.join('/')} ms, speedup ${r.speedup.toFixed(2)}x`);
}

/** 7-Zip's own benchmark, as the owner ran it on the iPhone: Tot rating (bigger = better), -mmt1 and -mmtN. */
async function sevenZip(r, cfg, p, sh) {
  // 7-Zip's own benchmark, as the owner ran it on the iPhone (APK7 = a folder with Alpine's aarch64 7zip, libgcc and
  // libstdc++ .apk files; not in the repository): Tot rating, bigger = better, -mmt1 and -mmtN
  if (process.env.APK7) {
    for (const f of fs.readdirSync(process.env.APK7).filter((x) => x.endsWith('.apk'))) {
      const b = fs.readFileSync(path.join(process.env.APK7, f));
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
    await sh('apk add --allow-untrusted --no-network /tmp/apk7/*.apk >/dev/null 2>&1; rm -rf /tmp/apk7', 300000);
    const z = async (t) => {
      const o = await sh(`7zz b 1 -md18 -mmt${t} | grep ^Tot: | awk '{print "@@Z=" $NF}'`, 900000);
      return num(o, 'Z');
    };
    r.z1 = await z(1);
    r.zN = r.nproc > 1 ? await z(r.nproc) : r.z1;
    say(`[${TAG}] ${cfg}: 7zz b -md18 Tot rating -mmt1 ${r.z1}, -mmt${r.nproc} ${r.zN}`);
  }
}

async function one(cfg) {
  const r = (R[cfg] = { err: '' });
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(
    fs.mkdtempSync(path.join(os.tmpdir(), 'cd-')),
    { viewport: { width: 1200, height: 800 } },
  );
  let peak = 0;
  const sampler = setInterval(() => {
    peak = Math.max(peak, pssMb());
  }, 2000);
  try {
    const p = ctx.pages()[0] || (await ctx.newPage());
    let crashed = false;
    p.on('crash', () => {
      crashed = true;
      say('[page crash]');
    });
    p.on('pageerror', (e) => say('[page error] ' + e.message));
    const { lim, until, sh } = tools(p);
    if (cfg !== 'def')
      await p.addInitScript((n) => {
        try {
          localStorage.setItem('uk-machine', JSON.stringify({ cpus: n }));
        } catch (e) {}
      }, +cfg);
    await lim(p.goto(`http://localhost:${PORT}/index.html?mem=${MEM}`), 60000, 'load');
    const tb = Date.now();
    await lim(
      p.evaluate(() => {
        if (!w) $('start').click();
      }),
      30000,
      'start',
    );
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
    r.boot = Date.now() - tb;
    r.iso = await p.evaluate(() => self.crossOriginIsolated === true);
    r.def = await p.evaluate(() => DEF_CPUS);
    r.saved = await p.evaluate(() => localStorage.getItem('uk-machine'));
    // the kernel brings the other CPUs up a moment after the prompt (unkernel's smp.md: after the first idle): wait for them
    await sh(
      'C=/sys/devices/system/cpu; i=0; while [ $i -lt 100 ] && [ "$(cat $C/online)" != "$(cat $C/present)" ]; ' +
        'do sleep 0.2; i=$((i+1)); done; sleep 1',
      60000,
    );
    r.upMs = Date.now() - tb - r.boot;
    let o = await sh(
      `echo ${K('NP')}$(grep -c ^processor /proc/cpuinfo) ${K('MA')}$(awk '/^MemAvailable/{print int($2/1024)}' /proc/meminfo)`,
    );
    r.nproc = num(o, 'NP');
    r.memAvail = num(o, 'MA');
    r.pssBoot = pssMb();
    say(
      `[${TAG}] ${cfg}: boot ${r.boot} ms, nproc ${r.nproc}, DEF_CPUS ${r.def}, MemAvailable ${r.memAvail} MB, PSS ${r.pssBoot} MB`,
    );
    // normal use: everyday commands answer
    o = await sh(
      `ls / >/dev/null && echo ${K('LS')}1; grep -c . /etc/os-release | sed 's/^/@@GR=/'; ps | wc -l | sed 's/^/@@PS=/'; ` +
        `echo hello > /tmp/h && cat /tmp/h | tr a-z A-Z | sed 's/^/@@TR=/'; uname -m | sed 's/^/@@UN=/'`,
      60000,
    );
    r.use =
      /@@LS=1/.test(o) && /@@GR=\d+/.test(o) && /@@PS=\d+/.test(o) && /@@TR=HELLO/.test(o) && /@@UN=aarch64/.test(o);
    await work(r, cfg, sh);
    await sevenZip(r, cfg, p, sh);
    r.pssPeak = Math.max(peak, pssMb());
    // idle: Linux at the prompt, nothing typed
    const idleMin = cfg === 'def' ? IDLE_MIN : cfg === '1' ? IDLE1_MIN : 0;
    if (idleMin > 0) {
      await sh('rm -f /tmp/cd.txt; sync', 60000);
      await p.waitForTimeout(20000);
      const c0 = cpuSec(),
        t0 = Date.now();
      await p.waitForTimeout(idleMin * 60000);
      r.idleCpu = (100 * (cpuSec() - c0)) / ((Date.now() - t0) / 1000);
      r.idleMin = idleMin;
      r.pssIdle = pssMb();
      say(
        `[${TAG}] ${cfg}: idle ${idleMin} min: browser CPU ${r.idleCpu.toFixed(1)}% of one host core, PSS ${r.pssIdle} MB`,
      );
    }
    o = await sh(`echo ${K('ALIVE')}$((6*7))`, 60000);
    r.alive = num(o, 'ALIVE') === 42 && !crashed;
  } catch (e) {
    r.err = String((e && e.message) || e).slice(0, 200);
    say('ERROR ' + ((e && e.stack) || e));
  }
  clearInterval(sampler);
  await ctx.close().catch(() => {});
}
try {
  for (const c of CONFIGS) await one(c);
} catch (e) {
  failures.push(String((e && e.message) || e));
}
clearTimeout(dog);
finish();
function finish() {
  const L = [];
  const want = Math.max(...[1, 2, 4].filter((n) => n <= Math.min(HWC, 8)).filter((n) => n <= 4));
  for (const c of CONFIGS) {
    const r = R[c];
    if (!r) continue;
    if (r.err) {
      failures.push(`${c}: ${r.err}`);
      L.push(`[${TAG}] ${c}: FAIL ${r.err}`);
      continue;
    }
    const expN = c === 'def' ? want : +c;
    if (r.nproc !== expN) failures.push(`${c}: nproc ${r.nproc}, expected ${expN}`);
    if (!r.iso) failures.push(`${c}: page not cross-origin isolated`);
    if (!r.use) failures.push(`${c}: everyday commands`);
    if (!r.alive) failures.push(`${c}: page crashed or stopped answering`);
    if (c === 'def' && r.saved) failures.push(`def: a setting was saved without a choice (${r.saved})`);
    if (c !== 'def' && !(r.saved || '').includes(`"cpus":${c}`)) failures.push(`${c}: the saved choice was not kept`);
    L.push(
      `[${TAG}] ${c === 'def' ? 'default' : 'saved ' + c} -> ${r.nproc} CPU: boot ${r.boot} ms ` +
        `(all CPUs online +${r.upMs} ms); PSS boot ${r.pssBoot} / peak ${r.pssPeak} MB; ` +
        `MemAvailable ${r.memAvail} MB; awk ${r.single.awk} ms, gzip ${r.single.gzip} ms, sh loop ${r.single.shloop} ms; ` +
        `${r.parN} x gzip ${r.parMs} ms = ${r.speedup.toFixed(2)}x` +
        (r.z1 ? `; 7zz Tot -mmt1 ${r.z1}, -mmt${r.nproc} ${r.zN}` : '') +
        (r.idleMin ? `; idle ${r.idleMin} min CPU ${r.idleCpu.toFixed(1)}% of a host core, PSS ${r.pssIdle} MB` : ''),
    );
  }
  const a = R['1'],
    d = R.def;
  if (a && d && !a.err && !d.err && a.single && d.single) {
    const pc = (x, y) => `${x - y >= 0 ? '+' : ''}${((x / y - 1) * 100).toFixed(1)}%`;
    L.push(
      `[${TAG}] default (${d.nproc}) vs 1 CPU (smaller time = better): boot ${pc(d.boot, a.boot)}, awk ${pc(d.single.awk, a.single.awk)}, ` +
        `gzip ${pc(d.single.gzip, a.single.gzip)}, sh loop ${pc(d.single.shloop, a.single.shloop)}; ` +
        `PSS peak ${d.pssPeak - a.pssPeak >= 0 ? '+' : ''}${d.pssPeak - a.pssPeak} MB; MemAvailable ${d.memAvail - a.memAvail} MB; ` +
        `parallel gzip work ${((a.parMs * d.parN) / (a.parN * d.parMs)).toFixed(2)}x the 1-CPU throughput`,
    );
  }
  failures = [...new Set(failures)];
  L.push(
    `[${TAG}] RESULT ${failures.length ? 'FAIL ' + failures.join('; ') : 'OK'} (host cores ${HWC}, mem ${MEM} MB, reps ${REPS})`,
  );
  const sum = L.join('\n');
  fs.writeFileSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'cores-default-summary.txt'), sum + '\n');
  console.log('=== SUMMARY ===\n' + sum);
  srv.close();
  process.exit(failures.length ? 1 : 0);
}
