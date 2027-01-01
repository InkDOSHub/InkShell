// X86-M3 smallest proof: static x86-64 ELFs typed in the InkShell shell run on x86jit (x86run -> inkwasi stub ->
// x86-worker.js), not qemu. Boots InkShell (unkernel) in the browser, copies hello and the sum_* ELFs into /tmp,
// checks output, exit status, a pipe and a file redirect, and times sum_reg/sum_call at N = 1e9 (compare M0 qemu).
// X86-M4b adds system()/posix_spawn/execve from x86 programs. X86-M5b adds fork (fork-x86), timed against qemu-x86_64.
// X86-M4a adds dynamic ELFs (PT_INTERP: musl's ld from a sysroot in /tmp, a library mmapped through the stub).
// Ends with === SUMMARY ===.   usage: BROWSER=webkit|chromium node x86jit/m3-inkshell.mjs   (from the repository root)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK = '1x00000000000000000000BB';
const root = process.cwd(),
  PORT = 8197;
const T = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
// cross-origin isolated (SharedArrayBuffer), as the page's service worker makes it on a real visit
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
const b = await engine.launch();
const p = await b.newPage();
p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
p.on('console', (m) => {
  const s = m.text();
  if (/x86|inkwasi|Worker/i.test(s)) console.log('[console]', s.slice(0, 200));
});
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&wisp=${encodeURIComponent(RELAY)}&tsk=${TSK}`);
await p
  .evaluate(() => {
    if (!window.w) document.getElementById('start')?.click();
  })
  .catch(() => {});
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
let t0 = Date.now();
while (Date.now() - t0 < 300000) {
  if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) break;
  await sleep(1000);
}
await sleep(5000);
console.log('crossOriginIsolated:', await p.evaluate(() => self.crossOriginIsolated));
let k = 0;
let trueMs = null; // best `true` round trip (startMs below)
const forkUs = {}; // X86-M5b: us per fork + exit + wait (lower = better)
let forkSplit = null; // X86-FORK-POOL: where one fork's time goes (ms), from the page's counters (window.__uk.inkwasi.fork)
const forkMem = [];
const forkStats = () => p.evaluate(() => ({ ...(window.__uk?.inkwasi?.fork || { n: 0 }) }));
const diffFork = (a, b) => {
  const n = b.n - (a.n || 0),
    o = { n, window: b.window, reused: (b.reused || 0) - (a.reused || 0) };
  for (const k of ['copy', 'post', 'worker', 'start', 'wait', 'restore', 'run', 'jit'])
    o[k] = n ? ((b[k] || 0) - (a[k] || 0)) / n : 0;
  return o;
};
// MB of resident memory of the browser's processes (RSS, from ps on the runner: all its Workers and the guest included), median of 5
const rssNow = () => {
  const out = execFileSync('ps', ['-eo', 'rss=,args='], { encoding: 'utf8' });
  let kb = 0;
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (m && /ms-playwright|pw-browsers|chrom|WebKit|headless_shell/i.test(m[2]) && !/node /.test(m[2])) kb += +m[1];
  }
  return kb / 1024;
};
const pageMem = async () => {
  const v = [];
  for (let i = 0; i < 5; i++, await sleep(400)) v.push(rssNow());
  return Math.round(v.sort((x, y) => x - y)[2]);
};
const sh = async (cmd, ms = 600000) => {
  const id = 'm' + ++k;
  await p.evaluate(() => term.clear());
  // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
  await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  const e = Date.now();
  while (Date.now() - e < ms) {
    const s = await text();
    if (s.includes(id + '-END')) return s;
    await sleep(10); // a short poll: timings below come from this loop
  }
  return null;
};
const rows = [],
  fails = [];
const check = (name, s, re, extra = '') => {
  const ok = !!(s && re.test(s));
  rows.push(`| ${name} | ${ok ? 'yes' : 'NO'} | ${extra} |`);
  if (!ok) fails.push(`${name}: ${(s || 'hang').slice(-200).replace(/\n/g, ' / ')}`);
  return ok;
};
const have = await sh('echo X86RUN=$(command -v x86run)', 30000);
check('x86run installed', have, /X86RUN=\/\S+x86run/);
const progs = ['hello', 'sum_reg.10000000', 'sum_reg.1000000000', 'sum_call.1000000000'];
for (const t of progs) {
  const b64 = fs.readFileSync(`x86jit/tests/bin/${t}`).toString('base64'),
    dst = t.replace(/\.1000+$/, (x) => (x === '.10000000' ? '' : '.1e9'));
  // the console shell's line editor drops lines over ~2 KB, so send the file in pieces
  await sh(`rm -f /tmp/x.b64`, 30000);
  for (let i = 0; i < b64.length; i += 1200) await sh(`printf %s ${b64.slice(i, i + 1200)} >> /tmp/x.b64`, 30000);
  await sh(`base64 -d /tmp/x.b64 > /tmp/${dst} && chmod +x /tmp/${dst}`, 60000);
}
check(
  'hello: output + cwd + exit 0',
  await sh('cd /tmp && x86run /tmp/hello; echo C=$?', 120000),
  /hello from x86-64 \(x86jit\)\s*\ncwd: \/tmp\s*\nC=0/,
);
check('sum_reg 1e7: output + exit 0', await sh('x86run /tmp/sum_reg; echo C=$?', 120000), /\n50000005000000\s*\nC=0/);
check('pipe: x86run | cat', await sh('x86run /tmp/sum_reg | cat; echo P=done', 120000), /\n50000005000000\s*\nP=done/);
check(
  'file: x86run > file',
  await sh('x86run /tmp/hello > /tmp/h.txt; echo L=$(wc -l < /tmp/h.txt) H=$(head -c 5 /tmp/h.txt)', 120000),
  /L=2 H=hello/,
);
// X86-M4a: dynamic ELFs. The interpreter (musl's ld-musl-x86_64.so.1, MIT, from the runner's musl package) and a test
// library go into a sysroot the test makes (the user's own, via apk, on a real device); the page serves nothing new.
const LD = process.env.X86_LD || '/lib/ld-musl-x86_64.so.1',
  dynStart = [];
if (!fs.existsSync(LD)) check('M4a: musl interpreter on the runner', null, /x/, `${LD} missing (apt-get install musl)`);
else {
  const put = [
    ['/tmp/hello-dyn', 'x86jit/tests/bin/hello-dyn'],
    ['/tmp/hello-lib', 'x86jit/tests/bin/hello-lib'],
    ['/tmp/x86root/lib/ld-musl-x86_64.so.1', LD],
    ['/tmp/x86root/lib/libm4.so', 'x86jit/tests/bin/libm4.so'],
  ];
  for (const [name, f] of put)
    await p.evaluate(
      ([name, b64]) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
        w.postMessage({ type: 'put', name, file: new File([bytes], 'x') });
      },
      [name, fs.readFileSync(f).toString('base64')],
    );
  const total = put.reduce((n, [, f]) => n + fs.statSync(f).size, 0);
  await sh(
    `while [ "$(cat ${put.map((x) => x[0]).join(' ')} 2>/dev/null | wc -c)" != ${total} ]; do sleep 1; done; chmod +x /tmp/hello-dyn /tmp/hello-lib`,
    120000,
  );
  check(
    'M4a: no sysroot = clear message, exit 134',
    await sh('X86_ROOT=/nonexistent x86run /tmp/hello-dyn; echo C=$?', 120000),
    /needs \/lib\/ld-musl-x86_64\.so\.1[\s\S]*C=134/,
  );
  check(
    'M4a: hello-dyn (PIE + ld-musl): argv + cwd + exit 0',
    await sh(`cd /tmp && X86_ROOT=/tmp/x86root x86run /tmp/hello-dyn a 'b c'; echo C=$?`, 120000),
    /hello-dyn argc=3 \[a\] \[b c\]\s*\ncwd: \/tmp\s*\nC=0/,
  );
  check(
    'M4a: hello-lib (libm4.so mmapped through the stub)',
    await sh('X86_ROOT=/tmp/x86root x86run /tmp/hello-lib; echo C=$?', 120000),
    /libm4\.so: sum 1\.\.1000 = 500500\s*\nC=0/,
  );
  check(
    'M4a: dynamic | cat',
    await sh('X86_ROOT=/tmp/x86root x86run /tmp/hello-dyn x | cat; echo P=done', 120000),
    /hello-dyn argc=2 \[x\][\s\S]*P=done/,
  );
  for (const [t, cmd] of [
    ['`true` (shell round trip; the rows below are minus this)', 'true'],
    ['static hello', 'x86run /tmp/hello'],
    ['hello-dyn', 'X86_ROOT=/tmp/x86root x86run /tmp/hello-dyn'],
    ['hello-lib', 'X86_ROOT=/tmp/x86root x86run /tmp/hello-lib'],
  ]) {
    dynStart.push([t, await startMs(cmd)]);
  }
}
// X86-M4b: system()/posix_spawn (clone VFORK -> one SPAWN-FAST call in the stub) and execve (the stub becomes the program)
{
  const put = [
    ['/tmp/spawn-x86', 'x86jit/tests/bin/spawn-x86'],
    ['/tmp/exec-x86', 'x86jit/tests/bin/exec-x86'],
    ['/tmp/fork-x86', 'x86jit/tests/bin/fork-x86'],
    ['/tmp/threads-x86', 'x86jit/tests/bin/threads-x86'],
    ['/tmp/wait-x86', 'x86jit/tests/bin/wait-x86'],
    ['/tmp/winepage-x86', 'x86jit/tests/bin/winepage-x86'], // X86-WINE-PAGE step 4
    ...(process.env.X86_BB ? [['/tmp/busybox', process.env.X86_BB]] : []), // X86-SIGCHLD: busybox 1.35.0 static musl (x86-m3.yml)
  ];
  if (!process.env.X86_BB) fails.push('X86_BB is not set: the static x86-64 busybox for the `wait` rows');
  for (const [name, f] of put)
    await p.evaluate(
      ([name, b64]) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
        w.postMessage({ type: 'put', name, file: new File([bytes], 'x') });
      },
      [name, fs.readFileSync(f).toString('base64')],
    );
  const total = put.reduce((n, [, f]) => n + fs.statSync(f).size, 0);
  await sh(
    `while [ "$(cat ${put.map((x) => x[0]).join(' ')} 2>/dev/null | wc -c)" != ${total} ]; do sleep 1; done; chmod +x ${put.map((x) => x[0]).join(' ')}`,
    120000,
  );
  const sp = await sh('x86run /tmp/spawn-x86 /tmp/sp.txt; echo C=$?', 180000);
  check('M4b: system("echo hi | wc -c")', sp, /\n\s*3\s*\nsystem: exit 0/);
  check('M4b: posix_spawn true / false: wait status', sp, /spawn true: err 0 exit 0\s*\nspawn false: err 0 exit 1/);
  check('M4b: posix_spawn missing file = ENOENT', sp, /spawn missing: err ENOENT/);
  check('M4b: posix_spawn dup2 > file + exit 0', sp, /spawn dup2 > file: err 0 got \[to-file\]\s*\nC=0/);
  check(
    'M4b: execve: the stub becomes /bin/echo',
    await sh('x86run /tmp/exec-x86; echo C=$?', 120000),
    /before exec\s*\nexec-ok\s*\nC=0/,
  );
  dynStart.push(['spawn-x86 (4 spawns + system)', await startMs('x86run /tmp/spawn-x86 /tmp/sp.txt')]);
  // X86-M5b: a real fork (the child's machine runs from a copy of the used memory in a Worker of its own)
  const fk = await sh('x86run /tmp/fork-x86; echo C=$?', 300000);
  check('M5b: fork: pipe from the child', fk, /pipe: \[child sees g=2 heap=child\]/);
  check('M5b: fork: the parent keeps its memory', fk, /copy: parent g=1 heap=parent/);
  check('M5b: fork: wait status', fk, /wait: exit 7/);
  check('M5b: fork + execve /bin/echo in the child', fk, /exec-in-child\s*\nexec \/bin\/echo: exit 0/);
  check('M5b: fork in a fork (grandchild)', fk, /grandchild: exit 13/);
  check('M5b: 20 forks in a row', fk, /loop: 20\/20/);
  check('M5b: cap of 8 live forks, then EAGAIN', fk, /cap: 8 forked, 2 EAGAIN\s*\nC=0/);
  // X86-SIGCHLD: ash's `wait` sleeps in rt_sigsuspend until its SIGCHLD handler ran (main: spun on ENOSYS for ever)
  const wt = await sh('timeout 90 x86run /tmp/wait-x86; echo C=$?', 120000);
  check('SIGCHLD: sigaction + sigsuspend, one child', wt, /one: same pid yes, exit 0, handler ran yes/);
  check('SIGCHLD: exit 7 + siginfo', wt, /seven: same pid yes, exit 7, siginfo pid ok code 1 status 7/);
  check(
    'SIGCHLD: 3 children, waitpid(pid), none left',
    wt,
    /three: 3 reaped, exit codes sum 6\s*\npid: b ok exit 5, a ok exit 4\s*\nnone left: -1 errno ECHILD\s*\nC=0/,
  );
  // the owner's iPad lines, with busybox sh run by x86run (its children are x86 busybox too)
  const bb = (c) => sh(`timeout 90 x86run /tmp/busybox sh -c '${c}'; echo C=$?`, 120000);
  check(
    'busybox sh: cmd > f & wait',
    await bb('/tmp/busybox echo CHILD_START > /tmp/w.txt & wait; echo WAIT_FINISHED; /tmp/busybox cat /tmp/w.txt'),
    /\nWAIT_FINISHED\s*\nCHILD_START\s*\nC=0/,
  );
  check('busybox sh: true & wait $!', await bb('/tmp/busybox true & wait $!; echo WAITPID=$?'), /\nWAITPID=0\s*\nC=0/);
  check(
    'busybox sh: exit 3 & wait $! = 3',
    await bb('/tmp/busybox sh -c "exit 3" & wait $!; echo CODE=$?'),
    /\nCODE=3\s*\nC=0/,
  );
  check(
    'busybox sh: 3 jobs & wait',
    await bb('for i in 1 2 3; do /tmp/busybox true & done; wait; echo THREE_DONE'),
    /\nTHREE_DONE\s*\nC=0/,
  );
  // X86-THREADS: pthreads as green threads in the program's own Worker; a deadlock ends with one line, not a hang
  const th = await sh('x86run /tmp/threads-x86; echo C=$?', 300000);
  check(
    'THREADS: 4 threads, mutex counter + __thread',
    th,
    /mutex: counter 400000 \(want 400000\)\s*\ntls: join sum 6006 \(want 6006\)/,
  );
  check(
    'THREADS: condvar, detached + sem, timedwait',
    th,
    /condvar: (po){10}\s*\ndetached: 3 posts seen\s*\ntimedwait: ETIMEDOUT\s*\n/,
  );
  // X86-SSE-FX: each thread keeps its own MXCSR rounding mode across switches (os/threads.mjs saves it per thread)
  check(
    'THREADS: MXCSR per thread',
    th,
    /mxcsr: main RC 111 \(want 111\), thread RC 1222 \(want 1222\)\s*\nthreads: OK\s*\nC=0/,
  );
  check(
    'THREADS: deadlock = one line + exit 1',
    await sh('x86run /tmp/threads-x86 deadlock; echo C=$?', 120000),
    // X86-BRIDGE-SIG: the main thread's tid is the program's real pid now; other threads count from 4194305
    /x86run: deadlock: all 2 threads wait on a futex \(tids \d+ 4194305\)\s*\nC=1/,
  );
  const fk0 = await forkStats();
  const ft = await sh('x86run /tmp/fork-x86 -t 20; echo C=$?', 300000),
    us = ft.match(/= (\d+) us per fork/);
  check('M5b: fork + exit + wait, 20 rounds', ft, /forkwait: 20\/20 .*\nC=0/, us ? `${us[1]} us per fork` : '');
  if (us) forkUs.x86run = +us[1];
  forkSplit = diffFork(fk0, await forkStats());
  // X86-FORK-POOL: the browser's memory with 0, 1 and 8 live forks
  await sleep(3000);
  forkMem.push(['0 forks, spare Worker alive', await pageMem()]);
  for (const n of [1, 8]) {
    await sh(
      `(x86run /tmp/fork-x86 -h ${n} 20 > /tmp/h.txt &); sleep 1; while ! grep -q live /tmp/h.txt; do sleep 1; done`,
      120000,
    );
    await sleep(3000);
    forkMem.push([`${n} live fork${n > 1 ? 's' : ''}`, await pageMem()]);
    await sh('while pgrep -f "fork-x86 -h" >/dev/null; do sleep 1; done', 120000);
  }
  // the spare goes after 30 s unused (inkwasi-run.js SPARE_MS): its idle cost = the first row minus this one
  await sleep(33000);
  const mb = await pageMem(),
    alive = await p.evaluate(() => !!window.__uk?.inkwasi?.x86Spare);
  forkMem.push([`0 forks, spare ${alive ? 'STILL alive' : 'gone'}`, mb]);
  check(
    'M5b: 10 forks killed (SIGKILL) free their places: fork again works',
    await sh('x86run /tmp/fork-x86 -k; echo C=$?', 300000),
    /kill: 8\/8 killed, then 3\/3 forks\s*\nC=0/,
  );
  dynStart.push(['fork-x86 (34 forks)', await startMs('x86run /tmp/fork-x86')]);
  // X86-WINE-PAGE step 4: X86_MEM=wine picks x86jit's Wine layout in x86-worker.js (off by default). With it: Wine-like
  // maps, fork with them, and an execve/posix_spawn/vfork of an x86 ELF stays on x86jit in Wine mode. Without it, an
  // exec'd x86 ELF still goes to the kernel (binfmt_misc), as before.
  const wo = await sh('cd /tmp && x86run /tmp/winepage-x86 10; echo C=$?', 300000);
  check('WINE-PAGE off: flat layout, Wine maps refused', wo, /probe: x86jit=1 wine=0\s*\nmaps: kuser FAIL/);
  check(
    'WINE-PAGE off: exec of an x86 ELF goes to the kernel',
    wo,
    /^(?![\s\S]*probe: x86jit=1[\s\S]*probe: x86jit=1)[\s\S]*vfork \+ execve: exit \d+/,
  );
  // X86-WINE-WEBKIT: the 4 GB layout (X86_WINE_L/H=2047), then the page's default (H 256 MB; area L down to the image
  // of this static, not PIE, probe at 0x400000)
  const wn = await sh(
    'cd /tmp && X86_MEM=wine X86_WINE_L=2047 X86_WINE_H=2047 x86run /tmp/winepage-x86 10; echo C=$?',
    300000,
  );
  check(
    'WINE-PAGE wine default layout: maps, fork, exec stays on x86jit',
    await sh('cd /tmp && X86_MEM=wine x86run /tmp/winepage-x86 1; echo C=$?', 300000),
    new RegExp(
      'maps: kuser ok, reserve ok, view ok, commit ok\\s*\\nfork: child sees the maps yes, parent keeps its own yes' +
        '\\s*\\nprobe: x86jit=1 wine=1\\s*\\nfork \\+ execve: exit 0',
    ),
  );
  check(
    'WINE-PAGE wine: Wine layout + KUSER, low reserve, view',
    wn,
    /probe: x86jit=1 wine=1\s*\nmaps: kuser ok, reserve ok, view ok, commit ok/,
  );
  check('WINE-PAGE wine: fork copies the maps', wn, /fork: child sees the maps yes, parent keeps its own yes/);
  check(
    'WINE-PAGE wine: execve / posix_spawn / vfork of an x86 ELF stay on x86jit in Wine mode',
    wn,
    new RegExp(
      ['fork \\+ execve: exit 0', 'posix_spawn: err 0 exit 0', 'vfork \\+ execve: exit 0']
        .map((l) => 'probe: x86jit=1 wine=1\\s*\\n' + l)
        .join('\\s*\\n'),
    ),
  );
  const wf = wn && wn.match(/forkwait: 10\/10, (\d+) us/);
  check('WINE-PAGE wine: 10 forks + exit + wait', wn, /forkwait: 10\/10.*\nC=0/, wf ? `${wf[1]} us per fork` : '');
}
// start time: page wall time, best of 3, minus the best of 3 for `true` (busybox date has no %N)
async function wallMs(cmd) {
  let best = 1e9;
  for (let i = 0; i < 3; i++) {
    const a = Date.now();
    await sh(`${cmd} > /dev/null`, 180000);
    best = Math.min(best, Date.now() - a);
  }
  return best;
}
async function startMs(cmd) {
  if (trueMs === null) trueMs = await wallMs('true');
  return cmd === 'true' ? trueMs : (await wallMs(cmd)) - trueMs;
}
let base = 0;
for (let i = 0; i < 3; i++) {
  const a = Date.now();
  await sh('true', 30000);
  base = i ? Math.min(base, Date.now() - a) : Date.now() - a;
}
const speed = [];
// the same ELF run natively on the runner (an x86-64 host): report only, the owner's goal is ~50% of native
const natMs = (f) => {
  const a = Date.now();
  execFileSync(f, { stdio: 'ignore' });
  return Date.now() - a;
};
const ofNat = (ms, nat) => (ms && nat ? `${((100 * nat) / ms).toFixed(1)}%` : 'none');
for (const [t, per, bin] of [
  ['sum_reg.1e9', 4, 'sum_reg.1000000000'],
  ['sum_call.1e9', 10, 'sum_call.1000000000'],
]) {
  const a = Date.now(),
    s = await sh(`x86run /tmp/${t} > /tmp/o.txt; echo R=$(cat /tmp/o.txt) C=$?`, 600000),
    ms = Date.now() - a - base,
    nat = natMs(`x86jit/tests/bin/${bin}`);
  if (check(`${t}: output`, s, /R=500000000500000000 C=0/, `${ms} ms`))
    speed.push(
      `| ${t.split('.')[0]} | ${per} | ${ms} | ${((per * 1e9) / (ms * 1000)).toFixed(1)} | ${nat} | ${ofNat(ms, nat)} |`,
    );
}
const natFork = (execFileSync('x86jit/tests/bin/fork-x86', ['-t', '20'], { encoding: 'utf8' }).match(
  /= (\d+) us per fork/,
) || [])[1];
// X86-M5b: the same fork test on qemu-x86_64 in the guest (today's default path for x86 files), as X86-M0 installs it
if (forkUs.x86run) {
  const ins = await sh(
    'apk update 2>&1 | tail -2; apk add -X https://dl-cdn.alpinelinux.org/alpine/v3.24/community qemu-x86_64 2>&1 | tail -4; ' +
      'echo Q=$(command -v qemu-x86_64)',
    900000,
  );
  if (check('qemu-x86_64 installed (fork timing)', ins, /Q=\/\S+/)) {
    const q = await sh('qemu-x86_64 /tmp/fork-x86 -t 20; echo C=$?', 300000),
      us = q.match(/= (\d+) us per fork/);
    check('qemu: fork + exit + wait, 20 rounds', q, /forkwait: 20\/20 .*\nC=0/, us ? `${us[1]} us per fork` : '');
    if (us) forkUs.qemu = +us[1];
    dynStart.push(['fork-x86 (34 forks) on qemu-x86_64', await startMs('qemu-x86_64 /tmp/fork-x86')]);
  }
}
console.log(
  `\n=== SUMMARY ===\n${process.env.BROWSER || 'chromium'}: X86-M3, static x86-64 ELFs in the InkShell shell on x86jit (x86run)`,
);
console.log('| check | ok | note |\n|---|---|---|\n' + rows.join('\n'));
console.log(
  'x86jit in the shell, N = 1e9, wall time incl. start (higher MIPS = better; M0 qemu-x86_64 for comparison)\n' +
    '| test | ins/iter | ms | MIPS | native ms | x86run = % of native (higher = better) |\n|---|---|---|---|---|---|\n' +
    speed.join('\n'),
);
if (dynStart.length)
  console.log(
    'start time, page wall time minus `true`, best of 3, 10 ms poll (ms, lower = better)\n| program | ms |\n|---|---|\n' +
      dynStart.map(([t, ms]) => `| ${t} | ${ms} |`).join('\n'),
  );
if (forkUs.x86run)
  console.log(
    'fork + exit + wait in the guest, 20 rounds (us per fork, lower = better)\n| path | us |\n|---|---|\n' +
      `| x86run (x86jit) | ${forkUs.x86run} |\n| qemu-x86_64 | ${forkUs.qemu ?? 'none'} |\n` +
      `| native on the runner | ${natFork ?? 'none'} |\n| x86run = % of native (higher = better) | ${ofNat(forkUs.x86run, natFork && +natFork)} |`,
  );
if (forkSplit)
  console.log(
    `where one fork goes in x86run, mean of ${forkSplit.n} forks (ms, lower = better; window = ${(forkSplit.window / 1048576).toFixed(0)} MB per fork)\n` +
      `${forkSplit.reused} took the Worker of a fork that had ended\n` +
      '| step | ms |\n|---|---|\n' +
      [
        ['parent: copy of the used memory', 'copy'],
        ['parent -> page message', 'post'],
        ['page: new Worker object', 'worker'],
        ['Worker start + x86jit load (from its own start)', 'start'],
        ['Worker made -> has the snapshot', 'wait'],
        ['child: window + restore', 'restore'],
        ['child: run to exit', 'run'],
        ['  of it JIT compile', 'jit'],
      ]
        .map(([t, k]) => `| ${t} | ${forkSplit[k].toFixed(2)} |`)
        .join('\n'),
  );
if (forkMem.length)
  console.log(
    'browser memory (RSS of its processes) with live forks (MB, lower = better)\n| forks | MB |\n|---|---|\n' +
      forkMem.map(([t, mb]) => `| ${t} | ${mb ?? 'none'} |`).join('\n'),
  );
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
await b.close();
srv.close();
process.exit(fails.length ? 1 : 0);
