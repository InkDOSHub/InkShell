// X86-WEBKIT-GROWTH: does the browser's web process keep memory after each program run in the InkShell page, and which kind?
// Boots the page, then runs one command N times in a row (each to its end) and logs after each run, for the web
// process (Linux /proc/PID/smaps_rollup, MB): Rss, Pss, Private_Dirty, Shared (Shared_Clean + Shared_Dirty), and the
// Workers alive in the page (counted test-only: window.Worker is wrapped before the page loads; terminate() counts out).
// At the end: a page-side garbage push (PAGEGC, MB of short-lived arrays in the main thread), then IDLE seconds without
// runs, sampled every 10 s, and the mappings of the web process whose Rss grew most since the start (smaps; a guest RAM
// or Wasm memory shows as one big anonymous mapping). Lower MB kept per run = better. Container/local only.
// MODE: x86 (x86run PROG ARGS; ENVX before it, e.g. X86_GC_NUDGE=50), py (python3 -c 'print(1)' under x86run,
//   PYROOT=<x86-64 sysroot .tgz with python3>, as x86run-py-nudge.mjs), wasm (a WebAssembly dash, no x86run), wasmloop
//   (that dash in a loop of CALLS echo lines), none (busybox true: no Worker). DIFF=1: per run, the mappings that changed.
// JSC_logGC=1 DEBUG=pw:browser in the environment (WebKit) adds JavaScriptCore's GC log, one heap per thread (how to
// read it: docs/briefs/X86-WEBKIT-GROWTH.md).
// usage (repository root): [BROWSER=webkit] [MODE=x86] [N=30] [IDLE=60] [PAGEGC=0] [MEM=3072] [PROG=x86jit/tests/bin/hello]
//   [ARGS=] [ENVX=] [DIFF=1] node x86jit/tests/x86run-grow.mjs        Ends with === SUMMARY ===.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const root = process.cwd(),
  MEM = process.env.MEM || '3072',
  N = +(process.env.N || 30),
  IDLE = +(process.env.IDLE ?? 60),
  PAGEGC = +(process.env.PAGEGC ?? 0),
  MODE = process.env.MODE || 'x86',
  ENVX = process.env.ENVX || '',
  PROG = process.env.PROG || 'x86jit/tests/bin/hello',
  ARGS = process.env.ARGS || '',
  PYROOT = process.env.PYROOT,
  TOP = +(process.env.TOP || 6),
  DIFF = !!process.env.DIFF;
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

// the web process(es) below this Node process (Playwright starts the browser as its child)
function webPids() {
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
  const out = [];
  const walk = (pp) => {
    for (const c of kids.get(pp) || []) {
      try {
        const s =
          fs.readFileSync(`/proc/${c}/cmdline`, 'utf8').replace(/\0/g, ' ') +
          ' ' +
          fs.readFileSync(`/proc/${c}/comm`, 'utf8');
        if (/WebKitWebProces|WPEWebProcess|WebContent|--type=renderer/.test(s)) out.push(c);
      } catch {}
      walk(c);
    }
  };
  walk(process.pid);
  return out;
}
// smaps_rollup of the web process with the largest Rss (Chromium has extra renderers for nothing here), MB
function roll() {
  let best = null;
  for (const pid of webPids()) {
    try {
      const t = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      const g = (k) => +(t.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) || [0, 0])[1] / 1024;
      const o = {
        pid,
        rss: g('Rss'),
        pss: g('Pss'),
        priv: g('Private_Dirty') + g('Private_Clean'),
        privDirty: g('Private_Dirty'),
        shared: g('Shared_Clean') + g('Shared_Dirty'),
        anon: g('Anonymous'),
      };
      if (!best || o.rss > best.rss) best = o;
    } catch {}
  }
  return best || { pid: 0, rss: 0, pss: 0, priv: 0, privDirty: 0, shared: 0, anon: 0 };
}
// every mapping of the web process: "start-end name" -> { size, rss, pss } (MB)
function maps(pid) {
  const out = new Map();
  let cur = null;
  try {
    for (const l of fs.readFileSync(`/proc/${pid}/smaps`, 'utf8').split('\n')) {
      const h = l.match(/^([0-9a-f]+-[0-9a-f]+) (\S+) \S+ \S+ \S+\s*(.*)$/);
      if (h) {
        const [a, b] = h[1].split('-').map((x) => Number.parseInt(x, 16));
        cur = { size: (b - a) / 1048576, rss: 0, pss: 0, name: `${h[2]} ${h[3] || '[anon]'}` };
        out.set(h[1], cur);
        continue;
      }
      const m = l.match(/^(Rss|Pss):\s+(\d+)/);
      if (m && cur) cur[m[1].toLowerCase()] = +m[2] / 1024;
    }
  } catch {}
  return out;
}

const b = await engine.launch();
const p = await b.newPage();
let crashed = false;
p.on('crash', () => {
  crashed = true;
  console.log('[page crashed]');
});
// test-only: count the page's Workers (made, terminated) by script name
await p.addInitScript(() => {
  const W = window.Worker;
  const c = (window.__wk = { made: 0, ended: 0, byUrl: {} });
  window.Worker = class extends W {
    constructor(u, o) {
      super(u, o);
      const k = String(u)
        .replace(/[?#].*$/, '')
        .split('/')
        .pop();
      this.__k = k;
      c.made++;
      c.byUrl[k] = (c.byUrl[k] || 0) + 1;
    }
    terminate() {
      if (!this.__ended) {
        this.__ended = true;
        c.ended++;
        c.byUrl[this.__k]--;
      }
      return super.terminate();
    }
  };
});
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&net=0&swap=0&mem=${MEM}`);
await p.evaluate(() => (window.w ? 0 : document.getElementById('start')?.click())).catch(() => {});
await p.waitForFunction(
  // biome-ignore lint/correctness/noUndeclaredVariables: w and bootTail are the page's (app.js)
  () => !!w && bootTail === null && window.__uk?.vm && window.__uk.wasi !== 'starting',
  null,
  { timeout: 300000 },
);
const guest = (cmd, ms = 600000) =>
  p.evaluate(
    async ([c, ms]) => {
      const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: ms });
      return `${r.stdout}${r.stderr || ''}`;
    },
    [cmd, ms],
  );
const put = async (name, file) => {
  const bytes = fs.readFileSync(file),
    a = roll();
  await p.evaluate(
    ([name, b64]) => {
      // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
      w.postMessage({ type: 'put', name, file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x') });
    },
    [name, bytes.toString('base64')],
  );
  await guest(`while [ "$(wc -c < ${name} 2>/dev/null)" != ${bytes.length} ]; do sleep 1; done`, 120000);
  const z = roll();
  // the copy itself (base64 through the test's page.evaluate) is main-thread garbage of the page, many times the file's size
  console.log(
    `copy of ${path.basename(file)} (${(bytes.length / 1048576).toFixed(1)} MB) into the guest: web Rss ${a.rss.toFixed(0)} -> ${z.rss.toFixed(0)} MB`,
  );
};
let cmd, want;
if (MODE === 'x86') {
  await put('/tmp/prog-x86', PROG);
  await guest('chmod +x /tmp/prog-x86');
  cmd = `${ENVX ? ENVX + ' ' : ''}x86run /tmp/prog-x86 ${ARGS}`;
  want = /\S/;
} else if (MODE === 'py') {
  if (!PYROOT || !fs.existsSync(PYROOT)) throw new Error('MODE=py needs PYROOT=<x86-64 sysroot .tgz with python3>');
  await put('/tmp/pyroot.tgz', PYROOT);
  await guest('mkdir -p /tmp/x86root && tar -xzf /tmp/pyroot.tgz -C /tmp/x86root && rm /tmp/pyroot.tgz');
  cmd = `${ENVX ? ENVX + ' ' : ''}X86_ROOT=/tmp/x86root x86run /tmp/x86root/usr/bin/python3 -c 'print(1)'`;
  want = /^1$/m;
} else if (MODE === 'wasmloop') {
  // a WebAssembly dash making CALLS write calls through the bridge (as many host round trips as a small program)
  cmd = `/usr/lib/inksoc/shx -c 'i=0; while [ $i -lt ${process.env.CALLS || 3000} ]; do echo $i; i=$((i+1)); done > /dev/null; echo x'`;
  want = /^x$/m;
} else if (MODE === 'wasm') {
  cmd = `/usr/lib/inksoc/shx -c "echo x"`;
  want = /^x$/m;
} else {
  cmd = 'true; echo x';
  want = /^x$/m;
}
// first run: warm-up (module loads, page caches), not counted
let first = await guest(`${cmd} 2>&1`);
if (!want.test(first)) console.log(`warm-up output: ${first.slice(0, 300)}`);
const settle = async () => {
  let a = roll();
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const c = roll();
    if (i >= 2 && Math.abs(c.rss - a.rss) < 4) return c;
    a = c;
  }
  return a;
};
const wk = () => p.evaluate(() => ({ ...window.__wk }));
const f = (x) => x.toFixed(0);
const line = (tag, r, w) =>
  console.log(
    `${new Date().toISOString()} ${tag} rss ${f(r.rss)} pss ${f(r.pss)} private ${f(r.priv)}` +
      ` (dirty ${f(r.privDirty)}) shared ${f(r.shared)} anon ${f(r.anon)}` +
      ` | workers alive ${w.made - w.ended} (made ${w.made}) ${JSON.stringify(w.byUrl)}`,
  );
const r0 = await settle(),
  m0 = maps(r0.pid);
let mPrev = m0;
line('start   ', r0, await wk());
const rows = [];
let bad = 0;
for (let i = 1; i <= N && !crashed; i++) {
  const t = Date.now();
  const out = await guest(`${cmd} 2>&1`);
  const ms = Date.now() - t;
  if (!want.test(out)) {
    bad++;
    console.log(`run ${i}: unexpected output: ${out.slice(0, 200)}`);
  }
  const r = await settle(),
    w = await wk();
  rows.push({ i, ms, ...r, live: w.made - w.ended });
  line(`run ${String(i).padStart(3)} ${String(ms).padStart(6)} ms`, r, w);
  if (DIFF) {
    // which mappings changed in this run (Rss MB, by start-end and permissions)
    const mm = maps(r.pid),
      d = [...mm.entries()]
        .map(([k, v]) => ({ k, ...v, d: v.rss - (mPrev.get(k)?.rss || 0), was: mPrev.has(k) }))
        .filter((x) => Math.abs(x.d) >= 1)
        .sort((x, y) => y.d - x.d);
    const gone = [...mPrev.entries()].filter(([k]) => !mm.has(k)).reduce((n, [, v]) => n + v.rss, 0);
    console.log(
      `    changed: ${d
        .slice(0, 8)
        .map(
          (x) =>
            `${x.k.slice(0, 12)} ${x.name.slice(0, 20)} ${f(x.size)}M ${x.d > 0 ? '+' : ''}${f(x.d)}${x.was ? '' : ' new'}`,
        )
        .join('; ')}; rss of mappings gone ${f(gone)}`,
    );
    mPrev = mm;
  }
}
const rN = rows.at(-1) || r0;
const after = [];
if (PAGEGC && !crashed) {
  // test-only: short-lived garbage in the page's main thread, to make its JavaScript engine collect (no gc() in a page)
  console.log(`${new Date().toISOString()} page GC push starts`);
  await p.evaluate(async (mb) => {
    for (let i = 0; i < mb; i++) {
      let a = new Array(1 << 15).fill(0).map((_, j) => ({ j }));
      a = null;
      if (i % 64 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  }, PAGEGC);
  const r = await settle();
  after.push(['page GC push', r]);
  line(`page GC push (${PAGEGC})`, r, await wk());
}
for (let s = 10; s <= IDLE && !crashed; s += 10) {
  await sleep(10000);
  const r = roll();
  after.push([`idle ${s} s`, r]);
  line(`idle ${String(s).padStart(4)} s     `, r, await wk());
}
const rE = after.at(-1)?.[1] || rN;
const mE = maps(rE.pid);
const grew = [...mE.entries()]
  .map(([k, v]) => ({ k, ...v, d: v.rss - (m0.get(k)?.rss || 0), was: m0.has(k) }))
  .sort((x, y) => y.d - x.d)
  .slice(0, TOP);
console.log('mappings whose Rss grew most (start -> end):');
for (const g of grew)
  console.log(
    `  ${g.k} ${g.name.slice(0, 40)} size ${f(g.size)} MB, rss +${f(g.d)} -> ${f(g.rss)} (pss ${f(g.pss)})${g.was ? '' : ' [new]'}`,
  );
const sumNew = [...mE.entries()].filter(([k]) => !m0.has(k)).reduce((n, [, v]) => n + v.rss, 0);
const sumOld = [...mE.entries()].filter(([k]) => m0.has(k)).reduce((n, [k, v]) => n + v.rss - m0.get(k).rss, 0);
const w = await wk().catch(() => ({ made: 0, ended: 0 }));
// slope: least squares of rss over the run number
const slope = (k) => {
  const n = rows.length;
  if (n < 2) return 0;
  const mx = rows.reduce((s, r) => s + r.i, 0) / n,
    my = rows.reduce((s, r) => s + r[k], 0) / n;
  return rows.reduce((s, r) => s + (r.i - mx) * (r[k] - my), 0) / rows.reduce((s, r) => s + (r.i - mx) * (r.i - mx), 0);
};
const tag = `container-${engine.name() === 'webkit' ? 'WebKit' : 'Chromium'} ${b.version()}`;
const what = MODE === 'x86' ? `x86run ${path.basename(PROG)} ${ARGS}` : MODE === 'py' ? "python3 -c 'print(1)'" : MODE;
console.log(`\n=== SUMMARY ===\n[${tag}] ${what}${ENVX ? ` (${ENVX})` : ''}, ${rows.length} runs, web process MB`);
console.log('| | Rss | Pss | Private | Private_Dirty | Shared | Anonymous |\n|---|---|---|---|---|---|---|');
const tr = (lab, r) =>
  console.log(
    `| ${lab} | ${f(r.rss)} | ${f(r.pss)} | ${f(r.priv)} | ${f(r.privDirty)} | ${f(r.shared)} | ${f(r.anon)} |`,
  );
tr('start (after 1 warm-up run)', r0);
tr(`after run ${rows.length}`, rN);
for (const [lab, r] of after) tr(lab, r);
console.log(
  `per run (least squares, lower = better): Rss ${slope('rss').toFixed(1)}, Pss ${slope('pss').toFixed(1)}, ` +
    `Private_Dirty ${slope('privDirty').toFixed(1)}, Shared ${slope('shared').toFixed(1)} MB`,
);
console.log(
  `kept at the end vs start: Rss ${f(rE.rss - r0.rss)} MB (${rows.length ? ((rE.rss - r0.rss) / rows.length).toFixed(1) : '-'} per run);` +
    ` in mappings that existed at the start ${f(sumOld)}, in new mappings ${f(sumNew)}`,
);
console.log(
  `Workers alive at the end ${w.made - w.ended} (made ${w.made}); max alive after a run ${Math.max(0, ...rows.map((r) => r.live))}`,
);
const ok = !crashed && !bad && rows.length === N;
console.log(`runs with a wrong output ${bad}${crashed ? ', the page crashed' : ''}\n${ok ? 'OK' : 'FAIL'}`);
await b.close().catch(() => {});
srv.close();
process.exit(ok ? 0 : 1);
