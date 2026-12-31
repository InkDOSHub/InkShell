// X86-WINE-PAGE: which Linux process/IPC features (the ones Wine's wineserver model uses) work in the InkShell page,
// two ways: under qemu-x86_64 (the guest's default x86 path: every call goes to the real kernel, the unkernel) and
// under x86run (x86jit + remote.mjs bridge). The program is x86jit/tests/bin/procipc-x86 (source procipc-x86.c), one
// test per run, each with `timeout`, so a hang in one costs only that line. Then (MEM4G=1, default) a probe of how many
// Workers can each hold a 4 GB wasm32 memory next to the booted guest, and the browser's RSS for them.
// Optional: A64_BIN = the same source built for aarch64 (static musl), run natively in the guest (no qemu in between);
// QEMU_BIN = Alpine's static aarch64 qemu-x86_64 (package qemu-x86_64), put in the guest when it has none and no
// network (the guest's /etc/kw-qemu installs it with apk otherwise).
// Verification only: it changes nothing in the page. Ends with === SUMMARY === and RESULT.
// X86-BRIDGE-UNIX: GATE = test names (comma list) that must be OK under x86run, or RESULT is FAIL (CI x86-m3.yml);
// TESTS = run only these tests; X86_BB = the static x86-64 busybox 1.35.0 (x86-m3.yml, the matrix's pinned file): a real
// program on AF_UNIX, busybox syslogd + logger over /dev/log, x86run against the guest's own (aarch64) busybox, both
// ways mixed too (gated with GATE set); sockcost = a pipe and a socketpair round trip on each path.
//   usage (repository root): [BROWSER=chromium|webkit] [ONLY=qemu|x86run] [MEM4G=0] [GATE=a,b] [TESTS=a,b] [X86_BB=file] [X86_BRIDGE=fast]
//     node x86jit/tests/procipc-page.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const root = process.cwd(),
  PORT = +(process.env.PORT || 8198),
  BIN = 'x86jit/tests/bin/procipc-x86';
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
// X86-BRIDGE-COST: UKWORKER=1 = the kernel in a Worker (as on Safari with its OPFS disk)
await p.goto(
  `http://localhost:${PORT}/index.html?engine=unkernel&data=0&net=0${process.env.UKWORKER === '1' ? '&ukworker=1' : ''}`,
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
// browser RSS (all its processes), MB, median of 3
const rss = async () => {
  const v = [];
  for (let i = 0; i < 3; i++, await sleep(300)) {
    let kb = 0;
    for (const line of execFileSync('ps', ['-eo', 'rss=,args='], { encoding: 'utf8' }).split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (m && /ms-playwright|pw-browsers|chrom|WebKit|headless_shell/i.test(m[2]) && !/node /.test(m[2])) kb += +m[1];
    }
    v.push(kb / 1024);
  }
  return Math.round(v.sort((x, y) => x - y)[1]);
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
if (process.env.A64_BIN) await put('/tmp/procipc-a64', process.env.A64_BIN);
if (process.env.QEMU_BIN) {
  await put('/tmp/qemu-x86_64', process.env.QEMU_BIN);
  await sh(
    '[ -x /usr/bin/qemu-x86_64 ] || cp /tmp/qemu-x86_64 /usr/bin/; mkdir -p /usr/gnemul/qemu-x86_64; : > /usr/gnemul/qemu-x86_64/.kw-ready',
    60000,
  );
}
console.log(
  (await sh('echo QEMU=$(command -v qemu-x86_64) $(qemu-x86_64 --version 2>&1 | head -1)', 60000))?.match(
    /QEMU=.*/,
  )?.[0],
);
const names = execFileSync(BIN, ['list'], { encoding: 'utf8' })
  .trim()
  .split('\n') // the runner is x86-64 Linux
  .filter((t) => !process.env.TESTS || process.env.TESTS.split(',').includes(t));
const BRIDGE = process.env.X86_BRIDGE ? `env X86_BRIDGE=${process.env.X86_BRIDGE} ` : '';
const gate = (process.env.GATE || '').split(',').filter(Boolean);
if (process.env.X86_BB) await put('/tmp/busybox', process.env.X86_BB);
const ways = [
  ['native', null],
  ...(process.env.A64_BIN ? [['aarch64', (t) => `cd /tmp && timeout 60 /tmp/procipc-a64 ${t}`]] : []),
  ['qemu', (t) => `cd /tmp && timeout 60 /tmp/procipc-x86 ${t}`],
  // X86-BRIDGE-COST: X86_BRIDGE=fast (or fast:W:P) runs the x86run column on the opt-in bridge path
  ['x86run', (t) => `cd /tmp && ${BRIDGE}timeout 60 x86run /tmp/procipc-x86 ${t}`],
  // X86-BRIDGE-SHM: WINE=1 adds x86run in Wine mode (X86_MEM=wine: shared memory between x86 processes), for the tests
  // in WINE_TESTS (comma list; default all); WINE_GATE = those that must be OK in it
  ...(process.env.WINE ? [['x86wine', (t) => `cd /tmp && X86_MEM=wine timeout 60 x86run /tmp/procipc-x86 ${t}`]] : []),
].filter(
  ([w]) =>
    !process.env.ONLY || w === 'native' || w === process.env.ONLY || (w === 'x86wine' && process.env.ONLY === 'x86run'),
);
const wineTests = (process.env.WINE_TESTS || '').split(',').filter(Boolean),
  wineGate = (process.env.WINE_GATE || '').split(',').filter(Boolean);
const res = {}; // res[test][way] = { ok, detail, ms }
for (const t of names) {
  res[t] = {};
  for (const [way, cmd] of ways) {
    if (way === 'x86wine' && wineTests.length && !wineTests.includes(t)) continue;
    let out, ms;
    const t0 = Date.now();
    if (!cmd) {
      try {
        out = execFileSync('timeout', ['20', path.resolve(BIN), t], { encoding: 'utf8', cwd: '/tmp' });
      } catch (e) {
        out = String(e.stdout || '');
      }
      ms = Date.now() - t0;
    } else {
      out = await sh(`${cmd(t)} 2>&1 | grep -E '^T |rror|signal|not '; echo RC=$?`, 90000);
      ms = Date.now() - t0;
    }
    const m = out && out.match(new RegExp(`T ${t} (OK|FAIL) ?(.*)`));
    res[t][way] = {
      ok: !!(m && m[1] === 'OK'),
      detail: m ? m[2].trim() : out ? 'no line: ' + out.replace(/\s+/g, ' ').slice(-120) : 'hang',
      ms,
    };
    console.log(`${way.padEnd(6)} ${t.padEnd(22)} ${m ? m[1] : 'NONE'} ${ms} ms  ${res[t][way].detail}`);
  }
}
console.log('\n| test | ' + ways.map(([w]) => w).join(' | ') + ' |\n|---|' + ways.map(() => '---|').join(''));
for (const t of names)
  console.log(
    `| ${t} | ` +
      ways
        .map(([w]) => {
          const r = res[t][w];
          if (!r) return '—';
          return `${r.ok ? 'OK' : 'FAIL'} (${r.ms} ms) ${r.ok ? '' : r.detail}`;
        })
        .join(' | ') +
      ' |',
  );
// cost of one system call on each path: getpid (x86jit answers it alone) and fcntl (the kernel answers it)
console.log(
  '\nns per call, mean of N calls (lower = better)\n| path | N | getpid | fcntl(F_GETFD) |\n|---|---|---|---|',
);
for (const [way, cmd] of ways) {
  if (way === 'x86wine') continue;
  const n = way === 'native' ? 200000 : 2000;
  let o;
  if (!cmd) o = execFileSync(path.resolve(BIN), ['callcost', String(n)], { encoding: 'utf8' });
  else o = await sh(cmd('callcost ' + n), 120000);
  const m = o?.match(/CALLCOST n=\d+ getpid (\d+) ns fcntl (\d+) ns/);
  console.log(`| ${way} | ${n} | ${m ? m[1] : '?'} | ${m ? m[2] : '?'} |`);
}
// X86-BRIDGE-UNIX: one round trip (write 1 byte, read it back) on a pipe and on an AF_UNIX socketpair
console.log('\nns per round trip, mean of N (lower = better)\n| path | N | pipe | socketpair |\n|---|---|---|---|');
const cost = {};
for (const [way, cmd] of ways) {
  if (way === 'x86wine') continue;
  const n = way === 'native' ? 200000 : 1000;
  let o;
  if (!cmd) o = execFileSync(path.resolve(BIN), ['sockcost', String(n)], { encoding: 'utf8' });
  else o = await sh(cmd('sockcost ' + n), 180000);
  const m = o?.match(/SOCKCOST n=\d+ pipe (\d+) ns socket (-?\d+) ns/);
  cost[way] = m ? [+m[1], +m[2]] : null;
  console.log(`| ${way} | ${n} | ${m ? m[1] : '?'} | ${m ? m[2] : '?'} |`);
}
// X86-BRIDGE-UNIX: a real program on AF_UNIX: busybox syslogd (binds /dev/log, SOCK_DGRAM, recv) and logger (musl's
// syslog(): socket, connect, send). The guest's own busybox (aarch64, native Linux) is the reference; each log line is
// compared without its time and host name ("user.notice tag: text").
const real = [];
if (process.env.X86_BB && (!process.env.ONLY || process.env.ONLY === 'x86run')) {
  const X = `${BRIDGE}x86run /tmp/busybox`,
    N = 'busybox';
  const pre = await sh('ls -l /dev/log 2>&1; pidof syslogd; echo PRE', 30000);
  console.log('\n/dev/log before:', (pre || '').replace(/\s+/g, ' ').slice(-160));
  for (const [name, d, l] of [
    ['native syslogd + native logger', N, N],
    ['x86run syslogd + x86run logger', X, X],
    ['native syslogd + x86run logger', N, X],
    ['x86run syslogd + native logger', X, N],
  ]) {
    const o = await sh(
      `rm -f /tmp/sl.log /dev/log; (timeout 60 ${d} syslogd -n -O /tmp/sl.log &); ` +
        'for i in $(seq 100); do [ -S /dev/log ] && break; sleep 0.2; done; ' +
        `${l} logger -t inktest hello-unix; ${l} logger -t inktest -p local3.err second-line; sleep 1; ` +
        'pkill -f "syslogd -n -O /tmp/sl.log"; sleep 1; sed "s/^/LOG /" /tmp/sl.log',
      120000,
    );
    const lines = [...(o || '').matchAll(/^LOG \w+ +\d+ [\d:]+ \S+ (\S+ inktest: .*)$/gm)].map((x) => x[1].trim());
    real.push([name, lines.join(' / ') || 'none: ' + (o || 'hang').replace(/\s+/g, ' ').slice(-200)]);
    console.log(`${name.padEnd(32)} ${real.at(-1)[1]}`);
  }
}
// X86-BRIDGE-SIG: real programs on signals, the same busybox 1.35.0 x86-64 under x86run against the guest's own: ash `trap`
// on a signal sent to itself, a TERM from a background child while ash sleeps (EINTR, then the trap), and `timeout`
// (its child ended by SIGTERM: the status the parent's wait4 sees). Output lines are compared; for `timeout` only its exit
// status (rc=143) and that it ends within 3 s: the shell's "Terminated" line does not come after the x86 timeout (a known
// difference, docs/briefs/X86-BRIDGE-SIG.md), and it is printed, not hidden. `timeout` runs its x86 child through the stub
// itself; the x86run rows send the signal to the pid of x86run (timeout, kill $!). X86RUN-EXEC: x86run is the stub itself
// (it was a script whose `exec` the WebAssembly sh ran as spawn + wait, so the signal ended the script and the x86 program
// went on as an orphan); every row is gated, the kill rows with "LEFT" when a process of the program is still there.
const sigReal = [],
  startMs = [];
let feOut = '',
  feOk = true;
if (process.env.X86_BB && (!process.env.ONLY || process.env.ONLY === 'x86run')) {
  // X86RUN-EXEC: x86run's start, measured in the guest before the signal rows (a program they leave
  // behind cannot slow it; no terminal round trip; /proc/uptime, busybox date has no %N):
  // 20 x `x86run busybox true` in a row
  for (let i = 0; i < 2; i++) {
    const o = await sh(
      'cd /tmp && a=$(cut -d" " -f1 /proc/uptime); for i in $(seq 20); do x86run /tmp/busybox true; done; ' +
        'echo START=$(awk -v a=$a \'{ printf "%d", ($1 - a) * 1000 / 20 }\' /proc/uptime)',
      120000,
    );
    startMs.push(+(o?.match(/START=(\d+)/)?.[1] ?? NaN));
  }
  console.log(`x86run start (x86run /tmp/busybox true, mean of 20, two sets): ${startMs.join(' ')} ms`);
  // X86RUN-EXEC: x86run's own answers, as the script gave them (usage, --help, a name found through $PATH, a relative path,
  // not found, no such file): output lines and exit codes
  {
    const o = await sh(
      '(cd /tmp && x86run; echo rc=$?; x86run ""; echo rc=$?; x86run -h; echo rc=$?; x86run --help | wc -l; ' +
        'PATH=/tmp:$PATH x86run busybox echo found; echo rc=$?; x86run ./busybox sh -c \'echo "$0"; exit 5\'; echo rc=$?; ' +
        'x86run no-such-x86; echo rc=$?; x86run ./no-such-x86; echo rc=$?; x86run /tmp; echo rc=$?) 2>&1 | sed "s/^/FE /"',
      120000,
    );
    feOut = [...(o || '').matchAll(/^FE (.*)$/gm)].map((x) => x[1].trim()).join(' / ');
    const u = 'usage: x86run PROG [ARGS...]   (static x86-64 ELF, run on x86jit instead of qemu-x86_64)';
    feOk =
      feOut ===
      [
        u,
        'rc=2',
        u,
        'rc=2',
        u,
        'rc=0',
        '1',
        'found',
        'rc=0',
        'sh',
        'rc=5',
        'x86run: no-such-x86: not found',
        'rc=127',
        'x86run: ./no-such-x86: no such file',
        'rc=127',
        'x86run: /tmp: no such file',
        'rc=127',
      ].join(' / ');
    console.log(`x86run answers: ${feOk ? 'OK' : 'FAIL'} ${feOut}`);
  }
  const cmds = [
    ['trap self', (B) => `${B} sh -c 'trap "echo GOT-USR1" USR1; kill -USR1 $$; echo after'`],
    [
      'trap while sleeping',
      (B) =>
        `${B} sh -c 'trap "echo GOT-TERM; exit 3" TERM; (sleep 1; kill -TERM $$) & while :; do sleep 0.2; done'; echo rc=$?`,
    ],
    [
      'timeout',
      (B) => `${B} timeout 1 ${B.replace('x86run ', '/usr/lib/inksoc/inkwasi /tmp/busybox ')} sleep 5; echo rc=$?`,
      (o) => o.replace(/^Terminated \/ /, ''),
    ],
    ['timeout via x86run', (B) => `${B} timeout 1 ${B} sleep 5; echo rc=$?`, (o) => o.replace(/^Terminated \/ /, '')],
    // X86RUN-EXEC: a signal sent to the pid of x86run itself (the guest's own timeout and kill, as a user types them), and
    // whether the program is still there after it ("sleep 5" in a process name: the orphan of the old x86run script)
    ['timeout -s INT via x86run', (B) => `timeout -s INT 1 ${B} sleep 5; echo rc=$?`],
    // (no INT row with `&`: a background job of a shell without job control starts with SIGINT ignored, natively too; the
    // timeout -s INT row sends it instead)
    ...['TERM', 'HUP', 'KILL'].map((s) => [
      `kill -${s} $! (x86run &)`,
      (B) =>
        `${B} sleep 5 & p=$!; sleep 1; kill -${s} $p; wait $p; echo rc=$?; ` +
        'pgrep -f "sleep 5" > /dev/null && echo LEFT || echo GONE',
      (o) => o.replace(/^(Terminated|Hangup|Killed)[^/]* \/ /, ''),
    ]),
    [
      'kill -USR1 $! caught (x86run &)',
      (B) =>
        `${B} sh -c 'trap "echo GOT-USR1; exit 4" USR1; while :; do sleep 0.2; done' & p=$!; sleep 1; kill -USR1 $p; ` +
        'wait $p; echo rc=$?',
    ],
  ];
  for (const [name, c, key = (o) => o] of cmds) {
    const row = [name];
    for (const B of ['busybox', 'x86run /tmp/busybox']) {
      const t0 = Date.now(),
        o = await sh(`(cd /tmp && ${c(B)}) 2>&1 | sed "s/^/SIG /"`, 60000);
      const lines = [...(o || '').matchAll(/^SIG (.*)$/gm)].map((x) => x[1].trim()).filter((l) => !/END/.test(l));
      row.push(lines.join(' / ') || 'none', Date.now() - t0);
    }
    row.push(key(row[1]) === key(row[3]) && row[1] !== 'none' && (!/timeout|kill/.test(name) || row[4] < 3000));
    sigReal.push(row);
    console.log(`signals ${name.padEnd(20)} native: ${row[1]} (${row[2]} ms) | x86run: ${row[3]} (${row[4]} ms)`);
  }
}
const sigRealOk = sigReal.every((r) => r[5]) && feOk;
const realOk = real.length > 0 && real.every(([, l]) => l === real[0][1]) && /second-line/.test(real[0]?.[1] || '');
// 4 GB wasm32 memories in Workers next to the booted guest: how many, and their RSS before/after touching 55 MB each
const mem = [];
if (process.env.MEM4G !== '0') {
  const base = await rss();
  mem.push(['guest booted, no extra Worker', base, '']);
  await p.evaluate(() => {
    const src = [
      "let mem;onmessage=(e)=>{try{if(e.data==='alloc'){mem=new WebAssembly.Memory({initial:65536,maximum:65536});",
      "postMessage('ok '+mem.buffer.byteLength)}else{const u=new Uint8Array(mem.buffer);",
      "for(let i=0;i<55*1048576;i+=4096)u[0x10000+i]=1;postMessage('touched')}}catch(x){postMessage('err '+x.message)}}",
    ].join('');
    window.__m4 = { url: URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), ws: [] };
  });
  const step = (i, msg) =>
    p.evaluate(
      ([i, msg]) =>
        new Promise((ok) => {
          const s = window.__m4;
          if (!s.ws[i]) s.ws[i] = new Worker(s.url);
          s.ws[i].onmessage = (e) => ok(String(e.data));
          s.ws[i].onerror = (e) => ok('worker error ' + (e.message || ''));
          s.ws[i].postMessage(msg);
          setTimeout(() => ok('timeout'), 30000);
        }),
      [i, msg],
    );
  let n = 0;
  for (; n < 10; n++) {
    const r = await step(n, 'alloc');
    if (!r.startsWith('ok')) {
      mem.push([`Worker ${n + 1}: 4 GB memory`, await rss(), r]);
      break;
    }
    if (n === 0 || n === 3 || n === 7 || n === 9) mem.push([`${n + 1} Workers x 4 GB, untouched`, await rss(), r]);
  }
  for (let i = 0; i < n; i++) await step(i, 'touch');
  mem.push([`${n} Workers x 4 GB, 55 MB touched in each`, await rss(), '']);
  const g = await sh('echo GUEST=$(echo alive)', 30000);
  mem.push(['guest shell still answers', null, g && /GUEST=alive/.test(g) ? 'yes' : 'NO']);
  await p.evaluate(() => window.__m4.ws.forEach((x) => x.terminate()));
  // live processes as the page runs them today: N x86-64 processes that each touched 55 MB (Wine's accessible memory
  // per Windows process, natively), under x86run (one Worker each, today's 256 MB window) and under qemu-x86_64
  for (const [way, run] of [
    ['x86run', 'x86run /tmp/procipc-x86'],
    ['qemu', '/tmp/procipc-x86'],
  ]) {
    const N = 8;
    await sleep(5000);
    mem.push([`baseline before the ${way} processes`, await rss(), '']);
    await sh(
      `rm -f /tmp/h*.txt; for i in $(seq ${N}); do ${run} hold 55 90 > /tmp/h$i.txt 2>&1 & done; echo started`,
      60000,
    );
    let ready = 0;
    const t0 = Date.now();
    for (; Date.now() - t0 < 80000; await sleep(1000)) {
      const o = await sh('echo READY=$(cat /tmp/h*.txt 2>/dev/null | grep -c "HOLD ready")', 30000);
      ready = +(o?.match(/READY=(\d+)/)?.[1] || 0);
      if (ready >= N) break;
    }
    const fr = await sh('free -m | sed -n 2p', 30000);
    mem.push([
      `${way}: ${ready}/${N} live processes x 55 MB touched (ready after ${Math.round((Date.now() - t0) / 1000)} s)`,
      await rss(),
      'guest `free -m`: ' + (fr?.match(/Mem:.*/)?.[0] || '?').replace(/\s+/g, ' '),
    ]);
    await sh('pkill -f "procipc-x86 hold"; sleep 2; wait; echo done', 60000);
  }
  console.log('\nbrowser RSS (MB, lower = better)\n| state | MB | note |\n|---|---|---|');
  for (const [s, mb, note] of mem) console.log(`| ${s} | ${mb ?? ''} | ${note} |`);
}
const nOk = (w) => names.filter((t) => res[t][w]?.ok).length;
console.log('\n=== SUMMARY ===');
for (const [w] of ways)
  console.log(`${w}: ${nOk(w)}/${w === 'x86wine' && wineTests.length ? wineTests.length : names.length} OK`);
const native = nOk('native') === names.length;
console.log(`browser: ${engine.name()} ${b.version()}`);
if (real.length)
  console.log(`real program (busybox syslogd + logger over /dev/log): ${realOk ? 'OK' : 'FAIL'} ${real[0][1]}`);
if (sigReal.length)
  console.log(
    `real program (busybox sh trap, timeout): ${sigRealOk ? 'OK' : 'FAIL'} ${sigReal.filter((r) => r[5]).length}/` +
      `${sigReal.length} rows match native (output identical: ${sigReal.filter((r) => r[1] === r[3]).length})`,
  );
if (startMs.length) console.log(`x86run start ms (mean of 20, lower = better): ${startMs.join(' ')}`);
if (feOut) console.log(`x86run answers (usage, $PATH, 127s): ${feOk ? 'OK' : 'FAIL'}`);
if (cost.x86run) console.log(`x86run round trip ns: pipe ${cost.x86run[0]}, socketpair ${cost.x86run[1]}`);
const gateBad = gate.filter((t) => !res[t]?.x86run?.ok);
if (gate.length)
  console.log(
    `gate (x86run): ${gate.length - gateBad.length}/${gate.length} OK${gateBad.length ? ' FAIL: ' + gateBad.join(' ') : ''}`,
  );
const wineBad = wineGate.filter((t) => !res[t]?.x86wine?.ok);
if (wineGate.length)
  console.log(
    `gate (x86run, X86_MEM=wine): ${wineGate.length - wineBad.length}/${wineGate.length} OK${wineBad.length ? ' FAIL: ' + wineBad.join(' ') : ''}`,
  );
const ok =
  native && !gateBad.length && !wineBad.length && (!gate.length || !process.env.X86_BB || (realOk && sigRealOk));
console.log(
  `RESULT ${ok ? 'OK' : 'FAIL'} (OK = the native reference passed every test` +
    (gate.length
      ? ', every GATE row passed under x86run and the real program matched'
      : '; the page columns are findings, not gates') +
    ')',
);
await b.close();
srv.close();
process.exit(ok ? 0 : 1);
