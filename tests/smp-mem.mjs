// Item SMP-COST, memory part (measuring only): where does the browser's memory go when Linux has more CPUs? Boots the page
// (COOP/COEP served) as W1 (1 CPU, UP kernel, Worker), S1 (the SMP kernel on 1 CPU), W2 and W4, rotating over ROUNDS, and
// reads /proc/PID/smaps of every browser process under this test at four points (all CPUs up; after one awk; after N gzip
// at once, N = CPUs; after 30 s idle). PSS is split by mapping kind: jit = anonymous executable (JIT code: JavaScriptCore's
// or V8's compiled WebAssembly and JS), anon = other anonymous memory (JS heaps, wasm memories, malloc, stacks), file =
// file-backed. Also: threads of the web process, the guest's MemTotal/MemAvailable. Same gate as smp-cost.mjs.
// Usage: [BROWSER=webkit|chromium] [ROUNDS=2] [CONFIGS=W1,S1,W2,W4] node tests/smp-mem.mjs   -> === SUMMARY ===
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const root = process.cwd();
const COI = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'cross-origin',
};
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};
const PORT = +(process.env.PORT || 8138);
const srv = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404, COI);
      res.end();
      return;
    }
    const size = fs.statSync(p).size;
    const h = {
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
  W1: { cpus: 1, q: Q + '&ukworker=1' },
  S1: { cpus: 2, q: Q + '&ukarg=nr_cpus=1' },
  W2: { cpus: 2, q: Q },
  W4: { cpus: 4, q: Q },
};
const CONFIGS = (process.env.CONFIGS || 'W1,S1,W2,W4').split(',').filter((c) => ALL[c]);
const ROUNDS = +(process.env.ROUNDS || 2);
const T0 = Date.now(),
  say = (s) => console.log(`[${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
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
      par.set(+d, {
        ppid: +st.slice(st.lastIndexOf(')') + 2).split(' ')[1],
        comm: st.slice(st.indexOf('(') + 1, st.lastIndexOf(')')),
      });
    } catch {}
  }
  const want = new Set([process.pid]),
    out = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, v] of par)
      if (!want.has(pid) && want.has(v.ppid)) {
        want.add(pid);
        out.push({ pid, comm: v.comm });
        grew = true;
      }
  }
  return out;
}
/** PSS (MB) of every browser process by kind of mapping, and the threads of the biggest one */
function mem() {
  const r = { jit: 0, guest: 0, anon: 0, file: 0, total: 0, threads: 0, web: 0 };
  let big = 0;
  for (const { pid } of kids()) {
    let s;
    try {
      s = fs.readFileSync(`/proc/${pid}/smaps`, 'utf8');
    } catch {
      continue;
    }
    let kind = 'file',
      pidPss = 0,
      cur = null;
    const maps = [];
    for (const line of s.split('\n')) {
      const h = /^[0-9a-f]+-[0-9a-f]+ (\S{4}) \S+ \S+ (\d+)\s*(.*)$/.exec(line);
      if (h) {
        const anon = h[2] === '0' || /^\[(heap|stack|anon)/.test(h[3]) || h[3] === '';
        kind = anon ? (h[1][2] === 'x' ? 'jit' : 'anon') : 'file';
        const [a, b] = line
          .split(' ')[0]
          .split('-')
          .map((x) => Number.parseInt(x, 16));
        cur = { mb: Math.round((b - a) / 1048576), perm: h[1], kind, pss: 0 };
        maps.push(cur);
        continue;
      }
      const m = /^Pss:\s+(\d+) kB/.exec(line);
      if (m) {
        if (cur) cur.pss += +m[1];
        // the guest's RAM: the one anonymous rw mapping of the wasm memory's size (1024 MB here)
        const k = kind === 'anon' && cur && cur.mb >= 1000 && cur.mb <= 1100 ? 'guest' : kind;
        r[k] += +m[1];
        pidPss += +m[1];
      }
    }
    if (pidPss > big) {
      big = pidPss;
      r.top = maps
        .sort((x, y) => y.pss - x.pss)
        .slice(0, 8)
        .map((x) => `${x.kind}:${x.perm}:${x.mb}MB:pss${Math.round(x.pss / 1024)}`)
        .join(' ');
      try {
        r.threads = +/Threads:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1];
      } catch {}
      r.web = Math.round(pidPss / 1024);
    }
  }
  for (const k of ['jit', 'guest', 'anon', 'file']) {
    r[k] = Math.round(r[k] / 1024);
    r.total += r[k];
  }
  return r;
}
const rows = [];
async function one(cfg, round) {
  const c = ALL[cfg],
    r = { cfg, round };
  r.load = await gate();
  const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(
    fs.mkdtempSync(path.join(os.tmpdir(), 'sm-')),
    {
      viewport: { width: 1200, height: 800 },
    },
  );
  try {
    const p = ctx.pages()[0] || (await ctx.newPage());
    const text = async () =>
      strip(
        await p.evaluate(() => {
          const b = term.buffer.active;
          let s = '';
          for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\n';
          return s;
        }),
      );
    const until = async (re, ms) => {
      const t0 = Date.now();
      for (;;) {
        const s = await text();
        if (re.test(s)) return s;
        if (Date.now() - t0 > ms) return null;
        await p.waitForTimeout(150);
      }
    };
    let seq = 0;
    const sh = async (cmd, ms = 300000) => {
      const id = ++seq;
      await p.evaluate(() => term.clear());
      // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
      await p.evaluate((t) => send(t), `${cmd}; echo SME${id}$((1+1))\r`);
      const s = await until(new RegExp(`^SME${id}2\\s*$`, 'm'), ms);
      return s == null ? '' : s.slice(0, s.search(new RegExp(`^SME${id}2`, 'm')));
    };
    await p.addInitScript((n) => {
      try {
        localStorage.setItem('uk-machine', JSON.stringify({ cpus: n }));
      } catch (e) {}
    }, c.cpus);
    await p.goto(`http://localhost:${PORT}/index.html?mem=1024&${c.q}`);
    await p.evaluate(() => {
      if (!w) $('start').click();
    });
    if (!(await until(/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m, 240000))) throw new Error('no prompt');
    await sh(
      'C=/sys/devices/system/cpu; i=0; while [ $i -lt 100 ] && [ "$(cat $C/online)" != "$(cat $C/present)" ]; do sleep 0.2; i=$((i+1)); done; sleep 3',
    );
    const o = await sh(`echo "@""@G=$(nproc) $(awk '/^MemTotal|^MemAvailable/{printf "%d ", $2/1024}' /proc/meminfo)"`);
    const g = (/@@G=(\d+) (\d+) (\d+)/.exec(o) || []).slice(1).map(Number);
    [r.nproc, r.memTotal, r.memAvail] = g;
    r.up = mem();
    await sh(`busybox awk 'BEGIN{for(i=0;i<500000;i++)s+=i}'`);
    r.awk = mem();
    await sh('busybox seq 1 1000000 > /tmp/sm.txt');
    const N = Math.max(1, r.nproc || 1);
    await sh(
      `for j in $(busybox seq ${N}); do busybox gzip -6 -c /tmp/sm.txt > /dev/null & done; wait; rm -f /tmp/sm.txt`,
    );
    r.par = mem();
    await p.waitForTimeout(30000);
    r.idle = mem();
    say(`[${TAG}] r${round} ${cfg}: ${JSON.stringify(r)}`);
  } catch (e) {
    r.err = String((e && e.message) || e).slice(0, 200);
    say('ERROR ' + r.err);
  }
  rows.push(r);
  await ctx.close().catch(() => {});
}
for (let round = 1; round <= ROUNDS; round++) {
  const k = (round - 1) % CONFIGS.length;
  for (const cfg of CONFIGS.slice(k).concat(CONFIGS.slice(0, k))) await one(cfg, round);
}
const med = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  return s.length ? s[(s.length - 1) >> 1] : NaN;
};
const L = [
  `[${TAG}] browser PSS in MB (smaller = better), medians of ${ROUNDS} rounds; jit = anonymous executable, guest = the guest RAM mapping, anon = other anonymous (JS heaps, malloc, stacks), file = file-backed`,
];
L.push('| machine | guest MemTotal / MemAvailable | point | total | jit | guest | anon | file | web process threads |');
L.push('|---|---|---|---|---|---|---|---|---|');
for (const cfg of CONFIGS) {
  const rs = rows.filter((r) => r.cfg === cfg && !r.err);
  for (const pt of ['up', 'awk', 'par', 'idle'])
    L.push(
      `| ${cfg} | ${med(rs.map((r) => r.memTotal))} / ${med(rs.map((r) => r.memAvail))} | ${pt} | ${['total', 'jit', 'guest', 'anon', 'file', 'threads'].map((k) => med(rs.map((r) => r[pt][k]))).join(' | ')} |`,
    );
}
const bad = rows.filter((r) => r.err);
L.push(`[${TAG}] RESULT ${bad.length ? 'FAIL ' + bad.map((r) => r.cfg + ': ' + r.err).join('; ') : 'OK'}`);
fs.writeFileSync('smp-mem-rows.json', JSON.stringify(rows, null, 1));
console.log('=== SUMMARY ===\n' + L.join('\n'));
srv.close();
process.exit(bad.length ? 1 : 0);
