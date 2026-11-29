// M9: where does the start cost of a WebAssembly program go on the unkernel engine (measure only, no fix). (CI round 2)
// node tests/m9-spawn-cost.mjs DIR   (DIR from tests/m3-prep.sh with python3 grep; needs `npm i unkernel@<pinned>`; GitHub Actions only)
// Phases per run come from outside inkwasi.js: the vsock connection is wrapped (timestamps of connect, HELLO, NEED, first CALL,
// exit_group CALL) and serveInkWasi's own opts.prof gives the Worker's marks (wasi.js setup/inst/ran, calls).
import { appendFileSync, writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2], N = 20;
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const summary = (l) => { console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n'); };

// a WASI module that only calls proc_exit(0): the floor of a WebAssembly start (hand-assembled)
const T = (s) => [s.length, ...Buffer.from(s)];
const tiny = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
  1, 8, 2, 0x60, 1, 0x7f, 0, 0x60, 0, 0,
  2, 36, 1, ...T('wasi_snapshot_preview1'), ...T('proc_exit'), 0, 0,
  3, 2, 1, 1, 5, 3, 1, 0, 1,
  7, 19, 2, ...T('memory'), 2, 0, ...T('_start'), 0, 1,
  10, 8, 1, 6, 0, 0x41, 0, 0x10, 0, 0x0b]);
writeFileSync(DIR + '/wtrue', tiny);

// WebAssembly.compile timing (main thread: the host compiles the module the first time a file version is seen)
const compiles = [];
const comp0 = WebAssembly.compile.bind(WebAssembly);
WebAssembly.compile = async (b) => { const t = performance.now(); try { return await comp0(b); } finally { compiles.push([b.length, performance.now() - t]); } };

const t0 = performance.now();
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
console.log(`boot ${((performance.now() - t0) / 1000).toFixed(1)} s`);

const recs = [], profs = [];
const u32 = (b, o) => ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0);
const spy = {
  listen: (port, cb) => vm.vsock.listen(port, (conn) => {
    const r = { tConn: performance.now(), first: -1, tHello: 0, tNeed: 0, tCall1: 0, tExit: 0, calls: 0 };
    recs.push(r);
    cb({
      readable: { getReader: () => { const rd = conn.readable.getReader(); return { read: async () => { const x = await rd.read(); if (!r.tHello && x.value && x.value.length >= 8) { r.tHello = performance.now(); r.first = u32(x.value, 4); } return x; } }; } },
      writable: { getWriter: () => { const w = conn.writable.getWriter(); return { write: (b) => {
        const now = performance.now(), type = u32(b, 4);
        if (type === 16 && !r.tNeed) r.tNeed = now;
        if (type === 17) { r.calls++; if (!r.tCall1) r.tCall1 = now; if (u32(b, 8) === 231) r.tExit = now; }
        return w.write(b); } }; } },
      close: () => conn.close(),
    });
  }),
};
const host = serveInkWasi(spy, { prof: true, log: (m) => { console.log('[inkwasi] ' + m); if (/ calls \d+ \(/.test(m)) profs.push(m); } });

const sh = async (cmd, timeout = 240000) => {
  const t = performance.now(); let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), code: r.exitCode, ms: performance.now() - t, t };
};
const must = async (cmd, to) => { const r = await sh(cmd, to); console.log(`$ ${cmd}\n${r.out.slice(-1500)}\n(exit ${r.code})`); return r; };

await must('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && cp /mnt/m3/wtrue /usr/local/bin/wtrue && chmod +x /usr/local/bin/wtrue && ls /proc/sys/fs/binfmt_misc');
await must('apk add python3 grep 2>&1 | grep -E "^(OK|ERROR)"', 600000);

await must("python3 -v -c pass 2>&1 | grep -cE '^# code object from'; python3 -v -c pass 2>&1 | grep -cE '^# (wrote|.*bytecode)'; python3 -c 'import sys;print(sys.path)'");
const parseProf = (m) => {
  const o = {}, s = m.slice(m.indexOf(': ') + 2);
  for (const t of s.split(', ')) { const k = t.match(/^(\S+) ([\d.]+)$/); if (k) o[k[1].replace(/^mod:.*/, 'mod')] = +k[2]; }
  const c = s.match(/calls (\d+) \(([\d.]+) ms\)/); if (c) { o.calls = +c[1]; o.callMs = +c[2]; }
  return o;
};
// one measured run -> phases (ms)
const run = async (cmd) => {
  const r0 = recs.length, p0 = profs.length;
  const r = await sh('exec ' + cmd);
  const rec = recs.slice(r0).find((x) => x.first === 1);
  if (!rec && r.code === 0 && cmd === 'true') return { total: r.ms }; // no WebAssembly: the exec floor
  if (!rec || r.code !== 0) return { fail: `exit ${r.code} ${r.out.slice(0, 200)} rec=${!!rec}` };
  const w = profs.length > p0 ? parseProf(profs[profs.length - 1]) : {};
  const end = r.t + r.ms, d = (a, b) => (w[a] != null && w[b] != null ? w[a] - w[b] : undefined);
  return { total: r.ms, toConn: rec.tConn - r.t, hello: rec.tHello - rec.tConn, hostPre: rec.tNeed - rec.tHello, needToCall: rec.tCall1 - rec.tNeed,
    bridge: rec.tExit - rec.tCall1, afterExit: end - rec.tExit, calls: rec.calls,
    wSetup: w.setup, wMod: d('mod', 'setup'), wImports: d('imports', 'mod'), wInst: d('inst', 'imports'), wRan: d('ran', 'inst'), wCallMs: w.callMs,
    wCompute: w.ran != null && w.inst != null && w.callMs != null ? w.ran - w.inst - w.callMs : undefined };
};
const med = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
const f = (v) => (v == null || Number.isNaN(v) ? 'n/a' : v.toFixed(1));
const KEYS = [['total', 'total exec (sh + program)'], ['toConn', 'exec start -> inkwasi connected (agent, sh, binfmt, inkwasi start, vsock connect)'], ['hello', 'connect -> HELLO read by host'],
  ['hostPre', 'HELLO -> NEED sent (module lookup)'], ['needToCall', 'NEED -> first CALL (Worker acquire + post + wasi.js setup + instantiate)'],
  ['bridge', 'first CALL -> exit_group (program run through the bridge)'], ['afterExit', 'exit_group -> exec returned'], ['calls', 'bridge calls (count)'],
  ['wSetup', 'worker: start msg -> wasi.js setup'], ['wMod', 'worker: module lookup (cache hit)'], ['wImports', 'worker: build imports'], ['wInst', 'worker: WebAssembly.Instance'],
  ['wRan', 'worker: instance -> _start returned'], ['wCallMs', 'worker: time inside synchronous bridge calls'], ['wCompute', 'worker: ran minus bridge calls (program own compute)']];
const out = { N, rows: {} };
const cases = [['python3 -c pass', 'python3 -c pass'], ['python3 -S -c pass', 'python3 -S -c pass'], ['python3 -I -S -c pass', 'python3 -I -S -c pass'],
  ['grep (0.7 MB C wasm) -c root /etc/passwd', 'grep -c root /etc/passwd'], ['wtrue (tiny wasm, floor)', 'wtrue'], ['busybox true (no wasm, exec floor)', 'true']];
for (const [name, cmd] of cases) {
  const first = await run(cmd), warm = [];
  let fails = 0;
  if (first.fail) console.log(`${name} first: ${first.fail}`);
  for (let i = 0; i < N; i++) { const r = await run(cmd); if (r.fail) { fails++; if (fails === 1) console.log(`${name}: ${r.fail}`); } else warm.push(r); }
  out.rows[name] = { first, warm };
  const lines = [`\n#### ${name} [CI-Node] (first run, then ${warm.length}/${N} warm: median, min-max)\n`, '| phase | first | median | min-max |', '|---|---|---|---|'];
  for (const [k, label] of KEYS) {
    const v = warm.map((x) => x[k]).filter((x) => x != null);
    lines.push(`| ${label} | ${f(first[k])} | ${f(med(v))} | ${v.length ? f(Math.min(...v)) + '-' + f(Math.max(...v)) : 'n/a'} |`);
  }
  summary(lines.join('\n'));
}
summary(`\nWebAssembly.compile calls (bytes, ms): ${JSON.stringify(compiles.map(([b, ms]) => [b, +ms.toFixed(1)]))}\nhost stats: ${JSON.stringify(host.stats)}`);
console.log('RESULT_JSON ' + JSON.stringify(out));
host.close();
await vm.stop();
process.exit(0);
