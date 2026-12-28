// X86-NUDGE-PY: python3 under x86run in the InkShell page, GC nudge off (the default) vs X86_GC_NUDGE=50, paired.
// Boots the page (as x86run-mem.mjs), copies an x86-64 Alpine sysroot with python3 (PYROOT: a .tgz of musl, libgcc,
// libstdc++, gcompat, python3 and its libraries, unpacked to /tmp/x86root) and the two workloads into the guest, then
// for each round runs every workload twice, nudge off and on, the order alternating (even rounds off first, odd rounds
// on first): a) start `python3 -c 'print(1)'`, b) x86jit/tests/nudge-cpu.py (pure-Python loop), c) nudge-gc.py (builds
// and drops big lists, dicts, strings). Per run: page wall time (ms from typing the line to its end marker, lower = better)
// and the browser's RSS from /proc (web process and the whole tree): peak while it runs and once it holds still after the end
// (MB above the RSS just before the run, and the absolute peak; lower = better). Outputs must be equal off vs on. One page session for all rounds (one
// warm-up run per workload and mode first, not counted). Container/local only (Linux /proc). Ends with === SUMMARY ===.
// usage (repository root): PYROOT=root.tgz [BROWSER=webkit] [ROUNDS=6] [CPU_N=...] [GC_N=...] [MEM=3072]
//   node x86jit/tests/x86run-py-nudge.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const root = process.cwd(),
  MEM = process.env.MEM || '3072',
  ROUNDS = +(process.env.ROUNDS || 6),
  CPU_N = process.env.CPU_N || '300000',
  GC_N = process.env.GC_N || '20',
  PYROOT = process.env.PYROOT,
  ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
if (!PYROOT || !fs.existsSync(PYROOT)) throw new Error('PYROOT=<sysroot .tgz with python3> is required');
const T = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const srv = http
  .createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return r.writeHead(404).end();
    r.writeHead(200, {
      'content-type': T[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'same-origin',
    });
    fs.createReadStream(p).pipe(r);
  })
  .listen(0);
await new Promise((ok) => srv.on('listening', ok));
const PORT = srv.address().port;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// RSS in MB of the processes below this Node process (Playwright starts the browser as its child): web process, all
function rss() {
  const kids = new Map();
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const pp = +st.slice(st.lastIndexOf(')') + 2).split(' ')[1];
      if (!kids.has(pp)) kids.set(pp, []);
      kids.get(pp).push(+d);
    } catch {}
  }
  const out = { web: 0, all: 0 };
  const walk = (pp) => {
    for (const c of kids.get(pp) || []) {
      try {
        const cmd = fs.readFileSync(`/proc/${c}/cmdline`, 'utf8').replace(/\0/g, ' ');
        const comm = fs.readFileSync(`/proc/${c}/comm`, 'utf8');
        const kb = +(fs.readFileSync(`/proc/${c}/status`, 'utf8').match(/^VmRSS:\s+(\d+)/m) || [0, 0])[1];
        if (/WebKitWebProces|WPEWebProcess|WebContent|--type=renderer/.test(cmd + ' ' + comm)) out.web += kb / 1024;
        out.all += kb / 1024;
      } catch {}
      walk(c);
    }
  };
  walk(process.pid);
  return out;
}

const b = await engine.launch();
const p = await b.newPage();
let crashed = false;
p.on('crash', () => {
  crashed = true;
  console.log('[page crashed]');
});
p.on('console', (m) => {
  const s = m.text();
  if (/x86|error|memory/i.test(s) && !/^x86 \d+ sys /.test(s)) console.log('[console]', s.slice(0, 200));
});
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&net=0&mem=${MEM}`);
await p.evaluate(() => (window.w ? 0 : document.getElementById('start')?.click())).catch(() => {});
const text = () =>
  p.evaluate(() => {
    const bb = term.buffer.active;
    let s = '';
    for (let i = 0; i < bb.length; i++) {
      const l = bb.getLine(i);
      if (l) s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
    }
    return s;
  });
const t00 = Date.now();
for (; Date.now() - t00 < 300000; await sleep(1000))
  if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) break;
await sleep(3000);
let k = 0;
const sh = async (cmd, ms = 600000) => {
  const id = 'm' + ++k;
  if (crashed) return null;
  await p.evaluate(() => term.clear());
  // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
  await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  for (const e = Date.now(); Date.now() - e < ms; await sleep(20)) {
    const s = await text().catch(() => '');
    if (crashed) return null;
    if (s.includes(id + '-END')) return s;
  }
  return null;
};
const put = [
  ['/tmp/pyroot.tgz', PYROOT],
  ['/tmp/nudge-cpu.py', 'x86jit/tests/nudge-cpu.py'],
  ['/tmp/nudge-gc.py', 'x86jit/tests/nudge-gc.py'],
];
for (const [name, f] of put)
  await p.evaluate(
    ([name, b64]) => {
      // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
      w.postMessage({ type: 'put', name, file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x') });
    },
    [name, fs.readFileSync(f).toString('base64')],
  );
const total = put.reduce((n, [, f]) => n + fs.statSync(f).size, 0);
const prep = await sh(
  `while [ "$(cat ${put.map((x) => x[0]).join(' ')} 2>/dev/null | wc -c)" != ${total} ]; do sleep 1; done; ` +
    'rm -rf /tmp/x86root && mkdir -p /tmp/x86root && tar -xzf /tmp/pyroot.tgz -C /tmp/x86root && rm /tmp/pyroot.tgz; ' +
    'echo PREP=$(ls /tmp/x86root/usr/bin/python3)',
  300000,
);
if (!/PREP=\/tmp\/x86root\/usr\/bin\/python3/.test(prep || '')) {
  console.log('prep failed:', (prep || 'hang').slice(-300));
  process.exit(1);
}
const PY = 'X86_ROOT=/tmp/x86root x86run /tmp/x86root/usr/bin/python3';
const work = [
  ['start', `-c 'print(1)'`, /^1$/m],
  ['cpu', `/tmp/nudge-cpu.py ${CPU_N}`, /^cpu \d+ .*$/m],
  ['gc', `/tmp/nudge-gc.py ${GC_N}`, /^gc \d+ .*$/m],
].filter(([w]) => !ONLY || ONLY.includes(w));
// one run: page wall time, RSS peak during it and 3 s after, minus RSS just before
// WebKit frees an ended Worker's memory some time later: wait until the RSS holds still (5 s at least, 30 s at most)
const settle = async () => {
  let a = rss();
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    const c = rss();
    if (i >= 4 && Math.abs(c.all - a.all) < 8) return c;
    a = c;
  }
  return a;
};
let rNext = null;
const one = async (w, args, re, on) => {
  const r0 = rNext || (await settle());
  let peak = { ...r0 };
  const iv = setInterval(() => {
    const r = rss();
    peak = { web: Math.max(peak.web, r.web), all: Math.max(peak.all, r.all) };
  }, 200);
  const t0 = Date.now();
  const s = await sh(
    `${on ? 'X86_GC_NUDGE=50 ' : ''}${PY} ${args} > /tmp/py.out 2>&1; echo C=$?; ` + `echo OUT=$(tail -1 /tmp/py.out)`,
  );
  const ms = Date.now() - t0;
  clearInterval(iv);
  const r1 = (rNext = await settle());
  const out = [...(s || '').matchAll(/OUT=(.*)/g)].pop()?.[1]?.trim() || '';
  const code = [...(s || '').matchAll(/C=(\d+)/g)].pop()?.[1];
  const ok = code === '0' && re.test(out);
  const row = {
    w,
    on,
    ms,
    ok,
    out,
    peakWeb: peak.web - r0.web,
    peakAll: peak.all - r0.all,
    afterWeb: r1.web - r0.web,
    afterAll: r1.all - r0.all,
    baseWeb: r0.web,
    absWeb: peak.web,
  };
  console.log(
    `${w} ${on ? 'on ' : 'off'} ${ms} ms, web +${row.peakWeb.toFixed(0)} peak` +
      ` / +${row.afterWeb.toFixed(0)} settled (base ${r0.web.toFixed(0)}), all +${row.peakAll.toFixed(0)} peak, ${ok ? 'ok' : 'BAD'} [${out.slice(0, 80)}]`,
  );
  return row;
};
const rows = [];
for (const [w, a, re] of work) for (const on of [false, true]) await one(w, a, re, on); // warm-up, not counted
for (let r = 0; r < ROUNDS && !crashed; r++)
  for (const [w, a, re] of work)
    for (const on of r % 2 ? [true, false] : [false, true]) rows.push({ ...(await one(w, a, re, on)), r });

const med = (v) => {
  const s = [...v].sort((x, y) => x - y),
    n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
};
const mean = (v) => v.reduce((x, y) => x + y, 0) / v.length;
const f0 = (x) => (Number.isFinite(x) ? Math.round(x).toLocaleString('en-US') : '-');
const tag = `container-${engine.name() === 'webkit' ? 'WebKit' : 'Chromium'} ${b.version()}`;
let bad = rows.filter((x) => !x.ok).length,
  differ = 0;
console.log(
  `\n=== SUMMARY ===\n[${tag}] python3 (Alpine x86-64) under x86run, nudge off vs X86_GC_NUDGE=50, ${ROUNDS} paired rounds, order alternating`,
);
console.log(
  '| workload | metric (lower = better) | off median | on median | off mean | on mean |' +
    ' off min-max | on min-max | pair (on - off) median | off-first pairs | on-first pairs |\n|---|---|---|---|---|---|---|---|---|---|---|',
);
for (const [w] of work) {
  const of = rows.filter((x) => x.w === w && !x.on),
    on = rows.filter((x) => x.w === w && x.on);
  const outs = new Set(rows.filter((x) => x.w === w).map((x) => x.out));
  if (outs.size !== 1) differ++;
  for (const [m, lab] of [
    ['ms', 'wall ms'],
    ['peakWeb', 'web RSS peak +MB'],
    ['afterWeb', 'web RSS settled after +MB'],
    ['absWeb', 'web RSS peak MB (absolute)'],
    ['peakAll', 'all RSS peak +MB'],
  ]) {
    const d = (fs) =>
      of
        .filter(fs)
        .map((x) => on.find((y) => y.r === x.r)[m] - x[m])
        .map(f0)
        .join(', ');
    const a = of.map((x) => x[m]),
      c = on.map((x) => x[m]);
    console.log(
      `| ${w} | ${lab} | ${f0(med(a))} | ${f0(med(c))} | ${f0(mean(a))} | ${f0(mean(c))} |` +
        ` ${f0(Math.min(...a))}-${f0(Math.max(...a))} | ${f0(Math.min(...c))}-${f0(Math.max(...c))} |` +
        ` ${f0(med(of.map((x) => on.find((y) => y.r === x.r)[m] - x[m])))} | ${d((x) => x.r % 2 === 0)} | ${d((x) => x.r % 2 === 1)} |`,
    );
  }
  console.log(`| ${w} | output | ${[...outs].join(' / ').slice(0, 120)} | | | | | | | | |`);
}
console.log(`runs ${rows.length}, failed ${bad}, workloads whose output differs ${differ}`);
console.log(!crashed && !bad && !differ && rows.length === ROUNDS * work.length * 2 ? 'OK' : 'FAIL');
await b.close().catch(() => {});
srv.close();
process.exit(!crashed && !bad && !differ ? 0 : 1);
