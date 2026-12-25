// X86-M3 smallest proof: static x86-64 ELFs typed in the InkShell shell run on x86jit (x86run -> inkwasi stub ->
// x86-worker.js), not qemu. Boots InkShell (unkernel) in the browser, copies hello and the sum_* ELFs into /tmp,
// checks output, exit status, a pipe and a file redirect, and times sum_reg/sum_call at N = 1e9 (compare M0 qemu).
// X86-M4b adds system()/posix_spawn/execve from x86 programs.
// X86-M4a adds dynamic ELFs (PT_INTERP: musl's ld from a sysroot in /tmp, a library mmapped through the stub).
// Ends with === SUMMARY ===.   usage: BROWSER=webkit|chromium node x86jit/m3-inkshell.mjs   (from the repository root)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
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
    `while [ "$(cat ${put.map((x) => x[0]).join(' ')} 2>/dev/null | wc -c)" != ${total} ]; do sleep 1; done; chmod +x /tmp/spawn-x86 /tmp/exec-x86`,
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
for (const [t, per] of [
  ['sum_reg.1e9', 4],
  ['sum_call.1e9', 10],
]) {
  const a = Date.now(),
    s = await sh(`x86run /tmp/${t} > /tmp/o.txt; echo R=$(cat /tmp/o.txt) C=$?`, 600000),
    ms = Date.now() - a - base;
  if (check(`${t}: output`, s, /R=500000000500000000 C=0/, `${ms} ms`))
    speed.push(`| ${t.split('.')[0]} | ${per} | ${ms} | ${((per * 1e9) / (ms * 1000)).toFixed(1)} |`);
}
console.log(
  `\n=== SUMMARY ===\n${process.env.BROWSER || 'chromium'}: X86-M3, static x86-64 ELFs in the InkShell shell on x86jit (x86run)`,
);
console.log('| check | ok | note |\n|---|---|---|\n' + rows.join('\n'));
console.log(
  'x86jit in the shell, N = 1e9, wall time incl. start (higher MIPS = better; M0 qemu-x86_64 for comparison)\n' +
    '| test | ins/iter | ms | MIPS |\n|---|---|---|---|\n' +
    speed.join('\n'),
);
if (dynStart.length)
  console.log(
    'start time, page wall time minus `true`, best of 3, 10 ms poll (ms, lower = better)\n| program | ms |\n|---|---|\n' +
      dynStart.map(([t, ms]) => `| ${t} | ${ms} |`).join('\n'),
  );
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
await b.close();
srv.close();
process.exit(fails.length ? 1 : 0);
