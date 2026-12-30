// X86-BRIDGE-COST: where the time of one forwarded x86run call goes, step by step, in the real page (measuring only).
// Path of one call: x86 Worker (x86-worker.js sys) -> 'call' message -> page (inkwasi-run.js serve) -> Link.call (vsock
// stream) -> unkernel kernel Worker ('vsock' message or its shared ring) -> guest kernel wakes the stub (inkwasi.c) ->
// the system call -> the stub's reply over vsock -> kernel Worker posts it -> page (Link.loop) -> SAB + Atomics.notify ->
// x86 Worker runs again. The page and every Worker are stamped from outside (Playwright init script and worker.evaluate:
// message arrivals and postMessage calls, epoch microseconds); ?wasiprof=1 adds the host's own per call counters
// (serve: wake, copy in, guest round trip, copy out) and the x86 Worker's (x86-worker.js m.prof: reply -> running).
// The guest program is x86jit/tests/bin/procipc-x86 (callcost N: getpid (getppid before #1063) stays in x86jit, fcntl(F_GETFD) is forwarded;
// sockcost N: pipe and socketpair round trips). Off/on pairs: X86_BRIDGE (empty = the normal path) is passed to x86run.
//   usage (repository root): [BROWSER=chromium|webkit] [N=2000] [MODES=,fast] [ROUNDS=2] [PROGS='label::cmd::md5;;...']
//     [UKWORKER=1: the kernel in a Worker, as on Safari with its OPFS disk] [RELAY=wss://... SETUP='x86setup python3']
//     [PUT=file=/guest/path,...] [PRE='shell command']
//     node x86jit/tests/bridge-cost-page.mjs
// Ends with === SUMMARY === and RESULT (OK = every run printed its numbers and every program gave the same output off/on).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
// PROGS: 'label::command::md5|rc' entries separated by ';;' (commands run in the guest shell, in /tmp)
const PROGS = (process.env.PROGS || '')
  .split(';;')
  .filter(Boolean)
  .map((x) => x.split('::').map((y) => y.trim()))
  .filter((x) => x[0]);
const root = process.cwd(),
  PORT = +(process.env.PORT || 8199),
  BIN = 'x86jit/tests/bin/procipc-x86',
  N = +(process.env.N || 2000),
  MODES = (process.env.MODES ?? ',fast').split(','),
  ROUNDS = +(process.env.ROUNDS || 2),
  STAMP = process.env.STAMP !== '0';
const T = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const srv = http
  .createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      r.writeHead(404);
      r.end();
      return;
    }
    r.writeHead(200, {
      'content-type': T[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
    });
    fs.createReadStream(p).pipe(r);
  })
  .listen(PORT);

// stamps: a ring of [kind, epoch us] per context, read after each run. Kinds: page side 'C' x86 'call' message in,
// 'P' vsock packets posted to the kernel Worker, 'K' vsock packets from the kernel Worker in; kernel Worker side
// 'k' vsock packets in (message), 'o' vsock packets posted out. Only while window.__bcOn / self.__bcOn.
const STAMPER = `(() => {
  const g = globalThis, now = () => (performance.timeOrigin + performance.now()) * 1000;
  g.__bc = { on: false, ev: [], types: {} };
  const st = (k, n) => { if (g.__bc.on && g.__bc.ev.length < 400000) g.__bc.ev.push(k, now(), n || 0); };
  const kind = (d) => (d === 'call' ? 'call' : d && typeof d === 'object' ? d.t || d.type || '?' : typeof d);
  const look = (d, dir) => { if (!g.__bc.on) return; const k = dir + ':' + kind(d); g.__bc.types[k] = (g.__bc.types[k] || 0) + 1; };
  // vsock streams (inkwasi-link.js): 'W' a write to a stream, 'R' a read of one resolved (bytes)
  if (typeof WritableStreamDefaultWriter !== 'undefined') {
    const w0 = WritableStreamDefaultWriter.prototype.write;
    WritableStreamDefaultWriter.prototype.write = function (c) { st('W', c && c.length); return w0.call(this, c); };
    const r0 = ReadableStreamDefaultReader.prototype.read;
    ReadableStreamDefaultReader.prototype.read = function () {
      return r0.call(this).then((x) => { if (x && x.value && x.value.length !== undefined) st('R', x.value.length); return x; });
    };
  }
  // the kernel's vsock driver imports (when the kernel runs in this context): 'k' the guest takes a packet, 'o' it sends one
  if (typeof WebAssembly !== 'undefined') {
    const wrap = (im) => {
      if (!im || typeof im !== 'object') return im;
      for (const ns of Object.values(im)) {
        if (!ns || typeof ns !== 'object') continue;
        for (const [n, k] of [['wasm_driver_vsock_send', 'o'], ['wasm_driver_vsock_recv', 'k']])
          if (typeof ns[n] === 'function' && !ns[n].__bc) {
            const f = ns[n];
            ns[n] = function (...a) { const r = f.apply(this, a); if (k === 'o' || r) st(k, k === 'k' ? r : a[2]); return r; };
            ns[n].__bc = 1;
          }
      }
      return im;
    };
    const i0 = WebAssembly.instantiate, I0 = WebAssembly.Instance, s0 = WebAssembly.instantiateStreaming;
    WebAssembly.instantiate = (m, im) => i0(m, wrap(im));
    if (s0) WebAssembly.instantiateStreaming = (m, im) => s0(m, wrap(im));
    WebAssembly.Instance = function (m, im) { return new I0(m, wrap(im)); };
    WebAssembly.Instance.prototype = I0.prototype;
  }
  if (typeof Worker !== 'undefined') {
    const W = Worker;
    g.Worker = class extends W {
      constructor(u, o) {
        super(u, o);
        this.addEventListener('message', (e) => {
          const d = e.data;
          look(d, 'in');
          if (d === 'call') st('C');
          else if (d && d.t === 'vsock') st('K', d.packets.length);
        });
      }
      postMessage(m, t) {
        look(m, 'out');
        if (m && m.t === 'vsock') st('P', m.packets.length);
        return super.postMessage(m, t);
      }
    };
  } else {
    g.addEventListener('message', (e) => { const d = e.data; look(d, 'in'); if (d && d.t === 'vsock') st('k', d.packets.length); });
    const pm = g.postMessage.bind(g);
    g.postMessage = (m, t) => { look(m, 'out'); if (m && m.t === 'vsock') st('o', m.packets.length); return pm(m, t); };
  }
})();`;

const b = await engine.launch();
const p = await b.newPage();
const workers = [];
if (STAMP) {
  await p.addInitScript(STAMPER);
  p.on('worker', (w) => {
    workers.push(w);
    w.evaluate(STAMPER).catch(() => {});
  });
}
p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
const logs = [];
p.on('console', (m) => {
  const s = m.text();
  if (/\[inkwasi\].*(IO|prof)/.test(s)) logs.push(s);
});
// network only with RELAY (x86setup of a sysroot: the CI relay, as x86jit/x86-setup.mjs)
const net = process.env.RELAY ? `wisp=${encodeURIComponent(process.env.RELAY)}&tsk=1x00000000000000000000BB` : 'net=0';
await p.goto(
  `http://localhost:${PORT}/index.html?engine=unkernel&data=0&${net}&wasiprof=1${process.env.UKWORKER === '1' ? '&ukworker=1' : ''}`,
);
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const t0 = Date.now(); Date.now() - t0 < 300000; await sleep(1000))
  if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) break;
await sleep(3000);
let k = 0;
const sh = async (cmd, ms = 300000) => {
  const id = 'm' + ++k;
  await p.evaluate(() => term.clear());
  // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
  await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  for (const e = Date.now(); Date.now() - e < ms; await sleep(20)) {
    const s = await text();
    if (s.includes(id + '-END')) return s;
  }
  return null;
};
const put = async (name, file) => {
  const bytes = fs.readFileSync(file);
  await p.evaluate(
    ([name, b64]) => {
      // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
      w.postMessage({ type: 'put', name, file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x') });
    },
    [name, bytes.toString('base64')],
  );
  await sh(`while [ "$(wc -c < ${name} 2>/dev/null)" != ${bytes.length} ]; do sleep 1; done; chmod +x ${name}`, 60000);
};
await put('/tmp/procipc-x86', BIN);
for (const f of (process.env.PUT || '').split(',').filter(Boolean)) {
  const [file, name] = f.split('=');
  await put(name, file);
}
// PRE: shell commands run once before the measurements (e.g. a new stub: PUT=file=/tmp/inkwasi.new
// PRE='cp /tmp/inkwasi.new /usr/lib/inksoc/inkwasi.n && mv /usr/lib/inksoc/inkwasi.n /usr/lib/inksoc/inkwasi')
// SETUP: e.g. `x86setup python3` (needs RELAY): the x86-64 sysroot for the dynamic programs in PROGS
if (process.env.SETUP) {
  const o = await sh(`${process.env.SETUP} 2>&1 | tail -4; ls -l /usr/x86_64-alpine/usr/bin/python3 2>&1`, 1500000);
  console.log('SETUP:', (o || 'hang').replace(/\s+/g, ' ').slice(-400));
}
if (process.env.PRE)
  console.log('PRE:', ((await sh(process.env.PRE + ' 2>&1 | tail -3', 1200000)) || 'hang').trim().slice(-300));

// all contexts: start / stop stamping, then collect
const ctxs = () => [p, ...workers];
const onOff = async (on) => {
  await Promise.all(
    ctxs().map((c) =>
      c
        .evaluate((v) => {
          if (globalThis.__bc) {
            globalThis.__bc.on = v;
            if (v) {
              globalThis.__bc.ev = [];
              globalThis.__bc.types = {};
            }
          }
        }, on)
        .catch(() => {}),
    ),
  );
};
const collect = async () => {
  const all = [];
  for (const c of ctxs()) {
    const r = await c
      .evaluate(() => globalThis.__bc && { ev: globalThis.__bc.ev, types: globalThis.__bc.types })
      .catch(() => null);
    if (process.env.DEBUG)
      console.log('ctx', (c.url && c.url()).slice(0, 60), r ? Object.keys(r.types).length : 'no __bc');
    if (r && r.ev.length) all.push({ url: (c.url && c.url()) || 'page', ...r });
    else if (r && Object.keys(r.types).length) all.push({ url: (c.url && c.url()) || 'page', ev: [], types: r.types });
  }
  return all;
};

// the per call chain of forwarded calls, from one 'W' (the page writes the call to the stub's stream) to the next: the first
// stamp of each kind in ORDER after it, and the time between consecutive kinds that were there. Medians and means over the
// calls, us; per call counts of each kind (packets, stream writes and reads). 'C' (the x86 Worker's message) is not the
// anchor: serve() often finds the next call in the buffer before that message arrives.
const ORDER = ['W', 'P', 'k', 'o', 'K', 'R'];
function chains(all) {
  const ev = [];
  for (const c of all) for (let i = 0; i < c.ev.length; i += 3) ev.push([c.ev[i], c.ev[i + 1], c.ev[i + 2]]);
  ev.sort((x, y) => x[1] - y[1]);
  const cs = [];
  for (let i = 0; i < ev.length; i++) if (ev[i][0] === 'W') cs.push(i);
  const steps = {},
    count = {};
  for (let c = 0; c + 1 < cs.length; c++) {
    const seg = ev.slice(cs[c], cs[c + 1] + 1);
    const at = [];
    let j = 0;
    for (const kd of ORDER) {
      const x = seg.findIndex((e, q) => q >= j && e[0] === kd);
      if (x < 0) continue;
      at.push([kd, seg[x][1]]);
      j = x;
    }
    at.push(['W2', seg.at(-1)[1]]);
    (steps['W>W2'] ||= []).push(seg.at(-1)[1] - seg[0][1]);
    // the stub's reply in several packets (frame: header, result, data): first -> last packet, last packet -> last read
    const lo = seg.findLastIndex((e) => e[0] === 'o'),
      fo = seg.findIndex((e) => e[0] === 'o'),
      lr = seg.findLastIndex((e) => e[0] === 'R');
    if (fo >= 0 && lr > lo) {
      (steps['o1>oN'] ||= []).push(seg[lo][1] - seg[fo][1]);
      (steps['oN>RN'] ||= []).push(seg[lr][1] - seg[lo][1]);
      (steps['W>RN'] ||= []).push(seg[lr][1] - seg[0][1]);
    }
    for (let q = 1; q < at.length; q++) (steps[at[q - 1][0] + '>' + at[q][0]] ||= []).push(at[q][1] - at[q - 1][1]);
    for (const e of seg.slice(0, -1)) count[e[0]] = (count[e[0]] || 0) + 1;
  }
  const n = Math.max(1, cs.length - 1),
    med = (v) => v.slice().sort((x, y) => x - y)[v.length >> 1],
    mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
  const out = { calls: cs.length - 1, perCall: {} };
  for (const [k, v] of Object.entries(count)) out.perCall[k] = +(v / n).toFixed(2);
  const pct = (v, q) => v.slice().sort((x, y) => x - y)[Math.min(v.length - 1, Math.floor(v.length * q))];
  // trimmed: the last 1% (the call that ends the run, the shell's own work) left out of the mean
  const tmean = (v) =>
    mean(
      v
        .slice()
        .sort((x, y) => x - y)
        .slice(0, Math.ceil(v.length * 0.99)),
    );
  for (const [s, v] of Object.entries(steps))
    out[s] = { n: v.length, med: +med(v).toFixed(1), p90: +pct(v, 0.9).toFixed(1), mean99: +tmean(v).toFixed(1) };
  return out;
}

const res = [];
const runOne = async (label, mode, cmd, re) => {
  const env = mode ? `export X86_BRIDGE=${mode}; ` : 'unset X86_BRIDGE; ';
  await sleep(500); // the previous run's last profile messages
  logs.length = 0;
  await onOff(true);
  const t0 = Date.now();
  const o = await sh(`cd /tmp && ${env}${cmd} 2>&1 | tail -5`, 600000);
  const ms = Date.now() - t0;
  await sleep(300); // this run's last profile messages
  const all = STAMP ? await collect() : [];
  await onOff(false);
  const m = o && o.match(re);
  const r = { label, mode: mode || 'off', ms, out: m ? m.slice(1).join(' ') : 'none: ' + (o || 'hang').slice(-200) };
  if (STAMP && /callcost/.test(cmd)) {
    r.chain = chains(all);
    r.types = all.map((c) => [c.url.replace(/\?.*$/, '').slice(-40), c.types]);
  }
  // per call, us: x86 Worker -> page (wake), page copy in, page -> stub -> page (req), copy out, page reply -> x86 Worker
  // running again (hw), whole call as the x86 Worker saw it (in); all calls of every x86 program of the run, every kind;
  // top: the most frequent calls (x86-64 number x count)
  const ios = logs
    .filter((x) => / IO /.test(x))
    .map((x) => {
      try {
        return JSON.parse(x.replace(/^.*? IO /, ''));
      } catch {
        return null;
      }
    });
  if (ios.length && ios.every(Boolean)) {
    const ops = ios.flatMap((j) => Object.entries(j.host?.ops || {})),
      n = ops.reduce((s, [, o]) => s + o.n, 0) || 1,
      sum = (k) => ops.reduce((s, [, o]) => s + o[k], 0),
      us = (x) => +((x * 1000) / n).toFixed(1),
      by = {};
    for (const [nr, o] of ops) by[nr] = (by[nr] || 0) + o.n;
    r.step = {
      progs: ios.length,
      n,
      wake: us(sum('wake')),
      in: us(sum('in')),
      req: us(sum('req')),
      out: us(sum('out')),
      hw: us(ios.reduce((s, j) => s + (j.hw || 0), 0)),
      all: us(ios.reduce((s, j) => s + (j.inMs || 0), 0)),
      top: Object.entries(by)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 8)
        .map(([k, v]) => `${k}x${v}`)
        .join(' '),
    };
  }
  res.push(r);
  console.log(JSON.stringify(process.env.VERBOSE ? r : { label, mode: r.mode, out: r.out, step: r.step }));
  return r;
};

for (let round = 0; round < ROUNDS; round++)
  for (const mode of round % 2 ? MODES.slice().reverse() : MODES) {
    await runOne(
      'callcost',
      mode,
      `x86run /tmp/procipc-x86 callcost ${N}`,
      /CALLCOST n=\d+ getp?pid (\d+) ns fcntl (\d+) ns/, // getpid since X86-BRIDGE-SIG (#1063)
    );
    await runOne(
      'sockcost',
      mode,
      `x86run /tmp/procipc-x86 sockcost ${N >> 1}`,
      /SOCKCOST n=\d+ pipe (\d+) ns socket (-?\d+) ns/,
    );
    for (const [label, cmd, check] of PROGS) {
      // one real program: its time (ms, the shell's clock around it), exit code and the md5 of its output (check 'md5': the
      // same off and on; 'rc': only the exit code, for output with timings in it such as 7-Zip's b)
      const r = await runOne(
        label,
        mode,
        `${cmd} > /tmp/bc.out 2>&1; echo "PROG rc=$? md5=$(md5sum < /tmp/bc.out | cut -c1-12)"; tail -c 300 /tmp/bc.out`,
        /PROG rc=(\d+) md5=(\w+)/,
      );
      r.out = `${r.ms} ${r.out}`; // ms: the test's clock around the shell command (it polls the terminal every 20 ms)
      r.check = check;
    }
  }

console.log('\n=== SUMMARY ===');
const by = {};
for (const r of res) (by[r.label] ||= {})[r.mode] = [...((by[r.label] || {})[r.mode] || []), r.out];
for (const [l, v] of Object.entries(by))
  console.log(
    `${l}: ${Object.entries(v)
      .map(([m, o]) => `${m} [${o.join(' | ')}]`)
      .join('  ')}`,
  );
// programs: the same exit code (and output, check md5) in every mode and round
const same = [];
for (const label of new Set(res.filter((r) => r.check).map((r) => r.label))) {
  const rs = res.filter((r) => r.label === label),
    key = (r) => (r.check === 'md5' ? r.out.split(' ').slice(1).join(' ') : r.out.split(' ')[1]);
  const ok = rs.every((r) => !/^none/.test(r.out) && key(r) === key(rs[0]) && r.out.split(' ')[1] === '0');
  same.push([label, ok]);
  const ms = (m) => rs.filter((r) => r.mode === m).map((r) => +r.out.split(' ')[0]);
  console.log(
    `program ${label}: ${ok ? 'same result in every run' : 'DIFFERENT or failed'}; ms ` +
      [...new Set(rs.map((r) => r.mode))].map((m) => `${m} ${ms(m).join('/')}`).join(', '),
  );
}
const ok = res.every((r) => !/^none/.test(r.out)) && same.every(([, o]) => o);
console.log(`RESULT ${ok ? 'OK' : 'FAIL'} (${process.env.BROWSER || 'chromium'}, N=${N})`);
await b.close();
srv.close();
process.exit(ok ? 0 : 1);
