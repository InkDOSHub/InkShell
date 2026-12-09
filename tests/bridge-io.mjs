// BRIDGE-IO (measure only, no fix): where the time of a WebAssembly program's file read, file write and start goes on the unkernel
// guest bridge (program Worker -> SharedArrayBuffer -> inkwasi.js -> vsock -> guest stub -> kernel). Uses serveInkWasi's opts.prof
// (opt-in counters in inkwasi.js / inkwasi-worker.js / wasi.js: none run when it is off). The same bridge code runs in the page.
// node tests/bridge-io.mjs DIR   (DIR from tests/m3-prep.sh with coreutils; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync, writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2], MB = 32, REPS = 2, N = 20;
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const T = (s) => [s.length, ...Buffer.from(s)];
// a WASI module that only calls proc_exit(0): the floor of a WebAssembly start (hand-assembled, as tests/m9-spawn-cost.mjs)
writeFileSync(DIR + '/wtrue', Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 8, 2, 0x60, 1, 0x7f, 0, 0x60, 0, 0,
  2, 36, 1, ...T('wasi_snapshot_preview1'), ...T('proc_exit'), 0, 0, 3, 2, 1, 1, 5, 3, 1, 0, 1, 7, 19, 2, ...T('memory'), 2, 0, ...T('_start'), 0, 1, 10, 8, 1, 6, 0, 0x41, 0, 0x10, 0, 0x0b]));

const compiles = [];
const comp0 = WebAssembly.compile.bind(WebAssembly);
WebAssembly.compile = async (b) => { const t = performance.now(); try { return await comp0(b); } finally { compiles.push([b.length, performance.now() - t]); } };

const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const recs = [], logs = [];
let TRACE = null; // BRIDGE-IO-FIX debug: nr:a0:a1:a2 of each call the host sends to the guest
const u32 = (b, o) => ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0);
const spy = { listen: (port, cb) => vm.vsock.listen(port, (conn) => { // timestamps of connect, HELLO, NEED, first CALL, exit_group CALL
  const r = { tConn: performance.now(), first: -1, tHello: 0, tNeed: 0, tCall1: 0, tExit: 0 }; recs.push(r);
  cb({ readable: { getReader: () => { const rd = conn.readable.getReader(); return { read: async () => { const x = await rd.read(); if (!r.tHello && x.value && x.value.length >= 8) { r.tHello = performance.now(); r.first = u32(x.value, 4); } return x; } }; } },
    writable: { getWriter: () => { const w = conn.writable.getWriter(); return { write: (b) => { const now = performance.now(), type = u32(b, 4);
      if (type === 16 && !r.tNeed) r.tNeed = now; if (type === 17 && TRACE) { const dv = new DataView(b.buffer, b.byteOffset); TRACE.push(`${dv.getUint32(8, true)}:${Number(dv.getBigInt64(24, true))}:${Number(dv.getBigInt64(32, true))}:${Number(dv.getBigInt64(40, true))}`); }
      if (type === 17) { if (!r.tCall1) r.tCall1 = now; if (u32(b, 8) === 231) r.tExit = now; } return w.write(b); } }; } },
    close: () => conn.close() });
}) };
const host = serveInkWasi(spy, { prof: true, log: (m) => logs.push(m) });
const sh = async (cmd, timeout = 300000) => {
  const t = performance.now(); let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), code: r.exitCode, ms: performance.now() - t, t };
};
const must = async (cmd, to) => { const r = await sh(cmd, to); console.log(`$ ${cmd}\n${r.out.slice(-400)}\n(exit ${r.code}, ${r.ms.toFixed(0)} ms)`); return r; };
const res = [];
const setup = await must('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && cp /mnt/m3/wtrue /usr/local/bin/wtrue && chmod +x /usr/local/bin/wtrue && apk add coreutils 2>&1 | grep -E "^(OK|ERROR)"', 600000);
res.push([/OK/.test(setup.out), 'apk add coreutils + wtrue']);
await must(`head -c ${MB * 1048576} /dev/urandom > /root/f && ls -l /root/f && cat /root/f > /dev/null`);

// one run: wall ms, exit code, the WebAssembly program's IO record (worker + host counters), phases of the start
const run = async (cmd) => {
  const r0 = recs.length, l0 = logs.length;
  const r = await sh('exec ' + cmd);
  const rec = recs.slice(r0).find((x) => x.first === 1), ls = logs.slice(l0);
  const io = ls.map((l) => /: IO (\{.*\})$/.exec(l)).filter(Boolean).map((m) => JSON.parse(m[1])).pop();
  const marks = (ls.find((l) => / calls \d+ \(/.test(l)) || '').split(': ').slice(1).join(': ');
  const mk = {}; for (const t of marks.split(', ')) { const k = t.match(/^(\S+) ([\d.]+)$/); if (k) mk[k[1].replace(/^mod:.*/, 'mod')] = +k[2]; }
  return { ms: r.ms, code: r.code, out: r.out, t: r.t, rec, io, mk };
};
const best = async (cmd, reps = REPS) => { let b = null; for (let i = 0; i < reps; i++) { const x = await run(cmd); if (!b || (x.code === 0 && x.ms < b.ms) || b.code !== 0) b = x; } return b; };
const num = (v) => (v == null || Number.isNaN(v) ? 'n/a' : v >= 100 ? v.toFixed(0) : v.toFixed(1));
const sum = (o, k) => Object.values(o || {}).reduce((t, x) => t + (x[k] || 0), 0);

// layers of one WebAssembly file-copy run (ms): group = the read (nr 0, 17) or write (1, 18) calls of the program
function layers(x, nrs, wk) {
  const io = x.io; if (!io || !io.host) return null;
  const rw = (o) => nrs.reduce((a, n) => { const e = o[n]; if (e) for (const k in e) a[k] = (a[k] || 0) + e[k]; return a; }, {});
  const w = rw(io.ops), h = rw(io.host.ops), all = io.ops, wasi = io.wasi[wk]; // wasi = [calls, bytes, ms]
  const run = x.mk.ran - x.mk.inst, otherN = Object.entries(all).filter(([n]) => !nrs.includes(+n));
  const callsAll = sum(all, 'pre') + sum(all, 'wait') + sum(all, 'post');
  const g = { calls: wasi[0], bytes: wasi[1], sysCalls: w.n || 0, run, fdMs: wasi[2] };
  g.avgWasi = wasi[0] ? wasi[1] / wasi[0] : 0; g.avgSys = w.n ? (w.bytes || 0) / w.n : 0;
  g.guest = h.req || 0;                       // host: vsock + guest stub + kernel syscall + vsock back
  g.hostCopy = (h.in || 0) + (h.out || 0);    // host: SharedArrayBuffer -> Array copy before, reply -> SharedArrayBuffer after
  g.workerCopy = (w.pre || 0) + (w.post || 0); // worker: data into the SAB, out of the SAB (slice)
  g.wake = (h.wake || 0) * 1 + io.hw * ((w.n || 0) / Math.max(1, io.hwn)); // worker -> host and host -> worker thread wake-up (epoch stamps)
  g.sched = Math.max(0, (w.wait || 0) - g.guest - g.hostCopy - g.wake);    // the rest of the wait: event loop / scheduling on the host
  g.wasiGlue = Math.max(0, wasi[2] - (w.pre || 0) - (w.wait || 0) - (w.post || 0)); // fd_read/fd_write code outside the bridge call (copies into/out of wasm memory)
  g.otherCalls = callsAll - (w.pre || 0) - (w.wait || 0) - (w.post || 0);           // open, fstat, lseek, ...
  g.compute = Math.max(0, run - callsAll - g.wasiGlue);                               // the program's own code
  g.fixed = otherN.length ? otherN.reduce((t, [, e]) => t + e.pre + e.wait + e.post, 0) / otherN.reduce((t, [, e]) => t + e.n, 0) : 0.05; // ms per small call (the bridge's fixed cost)
  return g;
}
const LAYERS = [['guest', 'guest round trip (vsock + stub + kernel syscall)'], ['wake', 'thread wake-ups (worker <-> host)'], ['sched', 'host event-loop wait (rest of the wait)'], ['hostCopy', 'host copies (SAB <-> request/reply)'],
  ['workerCopy', 'worker copies (SAB in/out)'], ['wasiGlue', 'wasi.js fd_read/fd_write glue (copy into/out of wasm memory)'], ['otherCalls', 'other calls (open, stat, lseek, ...)'], ['compute', 'program compute']];

const empty = await run('true');
const rows = [];
const table = [];
const cases = [
  ['read  WASM wc -l', '/usr/local/bin/wc -l /root/f', [0, 17], 'r'],
  ['read  busybox wc -l', 'busybox wc -l /root/f'],
  ['read  busybox cat > /dev/null', 'busybox cat /root/f > /dev/null'],
  ['read  busybox dd bs=1M', 'busybox dd if=/root/f of=/dev/null bs=1M'],
  ['write WASM seq > file', '/usr/local/bin/seq 1 4500000 > /root/g', [1, 18], 'w'],
  ['write busybox seq > file', 'busybox seq 1 4500000 > /root/g'],
];
for (const [name, cmd, nrs, wk] of cases) {
  const x = await best(cmd);
  const net = Math.max(1, x.ms - empty.ms);
  const row = { name, ms: x.ms, net, code: x.code, x };
  if (nrs) row.L = layers(x, nrs, wk);
  rows.push(row);
  console.log(`${name}: exit ${x.code} ${x.ms.toFixed(0)} ms (net of empty exec ${net.toFixed(0)} ms)${row.L ? ' ' + JSON.stringify(row.L) : ''}`);
}
const wsize = (await sh('stat -c %s /root/g')).out.trim();
const wMB = Number(wsize) / 1048576;

// 20 starts: first (compile) vs warm
const startCases = [['wtrue (tiny, floor)', 'wtrue'], ['coreutils wc (9 MB module)', '/usr/local/bin/wc -c /etc/hostname']];
const med = (a) => { const s = [...a].filter((v) => v != null && !Number.isNaN(v)).sort((p, q) => p - q), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
const starts = [];
for (const [name, cmd] of startCases) {
  const c0 = compiles.length, first = await run(cmd), cm = compiles.slice(c0).reduce((t, c) => t + c[1], 0);
  const warm = []; for (let i = 0; i < N; i++) { const x = await run(cmd); if (x.code === 0 && x.rec) warm.push(x); }
  const ph = (x) => ({ total: x.ms - empty.ms, toConn: x.rec ? x.rec.tConn - x.t : NaN, hello: x.rec ? x.rec.tHello - x.rec.tConn : NaN, lookup: x.rec ? x.rec.tNeed - x.rec.tHello : NaN,
    worker: x.rec ? x.rec.tCall1 - x.rec.tNeed : NaN, setupInst: x.mk.inst, inst: x.mk.inst - x.mk.imports, run: x.rec ? x.rec.tExit - x.rec.tCall1 : NaN, calls: x.io ? Object.values(x.io.ops).reduce((t, e) => t + e.n, 0) : NaN });
  const w = warm.map(ph), P = (k) => med(w.map((o) => o[k]));
  starts.push({ name, compile: cm, first: first.rec ? ph(first) : null, warm: { n: warm.length, total: P('total'), toConn: P('toConn'), hello: P('hello'), lookup: P('lookup'), worker: P('worker'), setupInst: P('setupInst'), inst: P('inst'), run: P('run'), calls: P('calls') } });
}
console.log('STARTS ' + JSON.stringify(starts));

let out_trace = '';
// BRIDGE-IO-FIX correctness: read-ahead and write gathering must not change a byte or hide an error
{
  TRACE = [];
  const c1 = await sh('/usr/local/bin/wc -lc /root/f | busybox tr -s " "; busybox wc -lc < /root/f | busybox tr -s " "');
  const l = c1.out.split('\n').map((x) => x.trim().split(' ').slice(0, 2).join(' '));
  res.push([l.length === 2 && l[0] === l[1], `read: WASM wc -lc = busybox (${l.join(' | ')})`]);
  { const t = TRACE; TRACE = null; if (l[0] !== l[1]) { const rl = t.filter((x) => /^0:/.test(x)); console.log('TRACE calls ' + t.length + ' reads ' + rl.length + '; non-read: ' + t.filter((x) => !/^0:/.test(x)).slice(0, 40).join(' ') + '; read lens: ' + rl.map((x) => x.split(':')[3]).slice(0, 60).join(',')); out_trace = 'TRACE ' + t.length + ' calls; non-read ' + t.filter((x) => !/^0:/.test(x)).slice(-12).join(' ') + '; reads ' + rl.map((x) => Math.round(x.split(':')[3] / 1024)).join(',').slice(0, 300); } }
  const c2 = await sh('/usr/local/bin/seq 1 4500000 > /root/h; busybox cmp /root/h /root/g && echo SAME');
  res.push([/SAME/.test(c2.out), `write: WASM seq > file is byte-identical to busybox seq (${c2.out.slice(-60)})`]);
  const c3 = await sh('/usr/local/bin/coreutils cat /root/f > /root/f2; busybox cmp /root/f /root/f2 && echo SAME');
  res.push([/SAME/.test(c3.out), `copy: WASM cat file > file (read-ahead + gathered writes) is identical (${c3.out.slice(-60)})`]);
  const c4 = await sh('mkdir -p /mnt/small && mount -t tmpfs -o size=1m tmpfs /mnt/small && /usr/local/bin/seq 1 4500000 > /mnt/small/x; echo EXIT=$?');
  res.push([/EXIT=[1-9]/.test(c4.out), `error: write to a full 1 MB disk surfaces as a non-zero exit (${c4.out.slice(-80).replace(/\n/g, ' ')})`]);
}

// ---- SUMMARY
const R = (n) => rows.find((r) => r.name.startsWith(n));
const out = ['=== SUMMARY ===', `${res[0][0] ? 'OK  ' : 'FAIL'} ${res[0][1]}`];
for (const r of res.slice(1)) out.push(`${r[0] ? 'OK  ' : 'FAIL'} ${r[1]}`);
let fails = res.filter((r) => !r[0]).length;
const fin = (r) => { if (!r.L || r.code !== 0) { out.push(`FAIL ${r.name}: exit ${r.code}${r.L ? '' : ', no IO record'}`); fails++; return false; } return true; };
const mbps = (mb, ms) => (mb / (ms / 1000)).toFixed(0) + ' MB/s';
const rd = R('read  WASM'), wr = R('write WASM');
const base = ['read  busybox wc', 'read  busybox cat', 'read  busybox dd', 'write busybox'].map((n) => R(n));
out.push(`[CI-Node] 32 MB file, best of ${REPS}, minus an empty exec (${empty.ms.toFixed(0)} ms): ` + rows.map((r) => `${r.name.replace(/\s+/g, ' ')} ${r.net.toFixed(0)} ms`).join('; '));
const lines = [];
let top = null;
for (const [r, mb, lab] of [[rd, MB, 'READ'], [wr, wMB, 'WRITE']]) {
  if (!r || !fin(r)) continue;
  const L = r.L, tot = L.run;
  const parts = LAYERS.map(([k, n]) => [k, n, L[k]]);
  lines.push(`${lab} ${mb.toFixed(1)} MB ${r.name.split('  ').pop().trim()}: run ${num(tot)} ms = ${mbps(mb, r.net)}; WASI ${L.calls} calls avg ${(L.avgWasi / 1024).toFixed(0)} KiB; bridge ${L.sysCalls} calls avg ${(L.avgSys / 1024).toFixed(0)} KiB, fixed cost ${num(L.fixed * 1000)} us/call`);
  lines.push('  ' + parts.map(([, n, v]) => `${n.split(' (')[0]} ${num(v)} ms ${((100 * v) / tot).toFixed(0)}%`).join('; '));
  const big = parts.slice().sort((p, q) => q[2] - p[2])[0];
  if (lab === 'READ') top = { L, big, tot, r, mb };
}
out.push(...lines);
const bb = base.filter(Boolean);
if (rd) out.push(`native baseline in the guest [CI-Node]: ${bb.map((r) => `${r.name.replace(/\s+/g, ' ')} ${r.net.toFixed(0)} ms`).join('; ')} -> WASM read is ${(rd.net / Math.min(...bb.slice(0, 3).map((r) => r.net))).toFixed(1)}x busybox`);
for (const s of starts) out.push(`START ${s.name} [CI-Node]: compile ${num(s.compile)} ms once (first run total ${s.first ? num(s.first.total) : 'n/a'} ms); warm median of ${s.warm.n}: total ${num(s.warm.total)} ms = connect ${num(s.warm.toConn)} + hello ${num(s.warm.hello)} + module lookup ${num(s.warm.lookup)} + worker/setup/instantiate ${num(s.warm.worker)} (instantiate ${num(s.warm.inst)}) + run ${num(s.warm.run)} (${num(s.warm.calls)} calls)`);
if (top) {
  const { L, big, tot } = top, per = { guest: 'bigger pieces / read-ahead in the host (fewer vsock round trips)', wake: 'fewer worker<->host switches (batch calls)', sched: 'host-side async wait: serve reads on a dedicated thread', hostCopy: 'copy-free SAB path (pass views, no slice)', workerCopy: 'read straight into the program memory', wasiGlue: 'copy once into wasm memory', otherCalls: 'cache stat/open', compute: 'nothing in the bridge (program-bound)' };
  const pieces = Math.max(1, Math.ceil((top.mb * 1048576) / 2097152)), save = Math.max(0, L.sysCalls - pieces) * L.fixed;
  const est = Math.min(60, (100 * save) / tot);
  out.push(`RECOMMEND: biggest layer in the WASM read = ${big[1]} ${num(big[2])} ms (${((100 * big[2]) / tot).toFixed(0)}%); top fix = ${per[big[0]]}; bigger pieces alone (${L.sysCalls} -> ${pieces} bridge calls at ${num(L.fixed * 1000)} us) saves ~${est.toFixed(0)}% of the read; queue item BRIDGE-IO-FIX, ${est >= 30 ? '3' : '2'} pts (est. gain ${est.toFixed(0)}-${Math.min(70, Math.round(est * 2))}%)`);
}
if (out_trace) out.push(out_trace);
const text = out.join('\n');
console.log(text);
writeFileSync('bridge-io-summary.txt', text + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
