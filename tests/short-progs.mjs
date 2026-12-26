// item SHORT-PROGS, step 1 (measurement only): where the time of one short program goes, from spawn to exit.
// SHORT-PROGS-SPLIT (measurement branch only, never merged): inkwasi-run.js/inkwasi-worker.js add get/deliver/fresh/idle marks.
// Loops of N programs run from BusyBox sh in the page's Linux; each case adds one part on top of the one before it:
//   builtin `:`           the shell loop alone
//   `( : )`               + fork, exit, wait in the kernel (no exec)
//   `/bin/busybox true`   + exec of BusyBox (aarch64, dynamic: ld-musl maps musl), its start and exit, under JIT2
//   same, ASLR off        what the JIT2 compiles again because the code moved (kwemu recompiles code seen at another address)
//   `shx -c :`            a catalog WebAssembly program (dash): stub exec in Linux, bridge, inkwasi Worker start, calls, exit
// Engine counters (vm.stats(): jit.compileMs/compiled, vsock) are read before and after each loop; ?wasiprof=1 prints the
// WebAssembly program's phases (before / hello / start / run / end) on the terminal every 20 programs.
// usage: BROWSER=chromium|webkit [N=200] node tests/short-progs.mjs   (repo root)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const PORT = +process.env.PORT || 8183;
const N = +process.env.N || 200;
const root = process.cwd();
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};

function serveFile(req, res) {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  const size = fs.statSync(p).size;
  const head = {
    'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m) {
    res.writeHead(200, { ...head, 'content-length': size });
    fs.createReadStream(p).pipe(res);
    return;
  }
  const a = m[1] ? +m[1] : size - +m[2];
  const b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  res.writeHead(206, { ...head, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
  fs.createReadStream(p, { start: a, end: b }).pipe(res);
}
const server = http.createServer(serveFile).listen(PORT);

const lines = [];
let bad = 0;
const check = (ok, what) => {
  if (!ok) bad++;
  lines.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  console.log(lines.at(-1));
};
const SH = '/usr/lib/inksoc/shx';
const CASES = [
  ['builtin :', ':'],
  ['( : ) fork+exit+wait', '( : )'],
  ['busybox true (fork+exec)', '/bin/busybox true'],
  ['busybox true, ASLR off', '/bin/busybox true', 'aslr0'],
  ['busybox echo >/dev/null', '/bin/busybox echo x >/dev/null'],
  ['wasm dash: shx -c :', `${SH} -c :`],
  ['wasm dash: shx -c "echo x"', `${SH} -c "echo x" >/dev/null`],
  ['wasm dash: shx -c :, ASLR off', `${SH} -c :`, 'aslr0'],
];
// a program never run before in this boot: its first run compiles its hot blocks (JIT2), the next ones find them
const COLD = ['/sbin/apk --version', '/usr/bin/ssl_client 2>/dev/null; true', '/bin/busybox true'];

const browser = await (WK ? pw.webkit : pw.chromium).launch();
const rows = [];
try {
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  // the program's Worker marks (wasi.js, ?wasiprof=1): ms from the start message to each phase, one console line per program
  const marks = [];
  p.on('console', (m) => {
    const x = /^\[inkwasi\] \S*shx: (.*\binst [\d.]+.*)$/.exec(m.text());
    if (x) marks.push(x[1]);
  });
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0&swap=0&data=0&wasiprof=1`);
  await p.waitForFunction(() => !!w && bootTail === null && window.__uk?.vm && window.__uk.wasi !== 'starting', null, {
    timeout: 240000,
  });
  const guest = (cmd) =>
    p.evaluate(async (c) => {
      const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: 280000 });
      return `${r.stdout}${r.stderr || ''}`;
    }, cmd);
  const there = await guest(
    `i=0; while [ $i -lt 120 ]; do [ -x ${SH} ] && ${SH} -c "echo yes" && break; sleep 0.5; i=$((i+1)); done 2>&1`,
  );
  if (there.trim() !== 'yes') throw new Error(`the WebAssembly shell did not come: ${there}`);
  const stats = () =>
    p.evaluate(() => {
      const s = window.__uk.vm.stats();
      return { cms: s.jit?.compileMs || 0, cn: s.jit?.compiled || 0, vs: s.vsock || {}, kw: s.kwemu || {} };
    });
  const screen = () =>
    p.evaluate(() => {
      const b = term.buffer.active;
      let s = '';
      for (let i = 0; i < b.length; i++) {
        const l = b.getLine(i);
        s += (l.isWrapped ? '' : '\n') + l.translateToString(true);
      }
      return s;
    });
  const first = await stats();
  console.log('engine stats keys: jit', Object.keys(first), 'vsock', JSON.stringify(first.vs).slice(0, 300));
  let base = 0;
  for (const [name, cmd, opt] of CASES) {
    await guest(`echo ${opt === 'aslr0' ? 0 : 2} > /proc/sys/kernel/randomize_va_space`);
    await guest(`i=0; while [ $i -lt 20 ]; do ${cmd}; i=$((i+1)); done`); // warm: page cache, Worker pool, first compiles
    const s0 = await stats();
    const t0 = Date.now();
    const out = await guest(`i=0; while [ $i -lt ${N} ]; do ${cmd} || echo BAD; i=$((i+1)); done; echo done`);
    const ms = (Date.now() - t0) / N;
    const s1 = await stats();
    const okRun = /done\s*$/.test(out) && !/BAD/.test(out);
    if (name === 'builtin :') base = ms;
    const vsd = {};
    for (const k of Object.keys(s1.vs))
      if (typeof s1.vs[k] === 'number') vsd[k] = +((s1.vs[k] - (s0.vs[k] || 0)) / N).toFixed(1);
    const row = {
      name,
      ms: +ms.toFixed(2),
      overLoop: +(ms - base).toFixed(2),
      compileMs: +((s1.cms - s0.cms) / N).toFixed(2),
      compiled: +((s1.cn - s0.cn) / N).toFixed(1),
      vsock: vsd,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
    check(okRun, `${name}: ${N} runs, ${row.ms} ms each`);
  }
  await guest('echo 2 > /proc/sys/kernel/randomize_va_space');
  for (const [aslr, cmd] of [...COLD.map((c) => [2, c]), ...COLD.slice(0, 1).map((c) => [0, c])]) {
    await guest(`echo ${aslr} > /proc/sys/kernel/randomize_va_space`);
    const one = async () => {
      const s0 = await stats(),
        t0 = Date.now();
      await guest(cmd + ' >/dev/null');
      const s1 = await stats();
      return { ms: Date.now() - t0, cms: s1.cms - s0.cms, cn: s1.cn - s0.cn };
    };
    const r1 = await one(),
      later = [];
    for (let i = 0; i < 5; i++) later.push(await one());
    const avg = (k) => +(later.reduce((a, x) => a + x[k], 0) / later.length).toFixed(1);
    const head = `${aslr ? '' : '(ASLR off; ran before with ASLR on) '}first run of ${cmd.split(' ')[0]}`;
    const msg =
      `${head}: ${r1.ms} ms (JIT2 ${r1.cms.toFixed(1)} ms, ${r1.cn} modules); ` +
      `next 5: ${avg('ms')} ms (JIT2 ${avg('cms')} ms, ${avg('cn')} modules)`;
    console.log(msg);
    lines.push('INFO ' + msg);
  }
  await guest('echo 2 > /proc/sys/kernel/randomize_va_space');
  // SHORT-PROGS step 2: inside the Worker, from its start message (ms; steady part: the first 20 skipped)
  const acc = {},
    seen = {};
  for (const l of marks.slice(20))
    for (const [, k, v] of l.matchAll(/(get|deliver|fresh|idle|mod:\w+|imports|inst|rm0|setup|exit|ran) ([\d.]+)/g)) {
      acc[k] = (acc[k] || 0) + +v;
      seen[k] = (seen[k] || 0) + 1;
    }
  const split = Object.keys(acc)
    .map((k) => `${k} ${(acc[k] / seen[k]).toFixed(2)} (${seen[k]})`)
    .join(' | ');
  console.log('Worker marks: ' + split);
  lines.push(`INFO Worker marks, ms from its start message (n programs): ${split}`);
  const prof = (await screen()).split('\n').filter((l) => /wasiprof/.test(l));
  console.log('---- wasiprof lines ----\n' + prof.join('\n'));
  lines.push(...prof.slice(-2).map((l) => 'INFO ' + l.trim()));
} catch (e) {
  check(false, `stopped: ${String(e?.message || e).slice(0, 300)}`);
}
await browser.close();
server.close();
const table = [
  '| case | ms per program | over the loop | JIT2 compile ms | blocks compiled |',
  '|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.name} | ${r.ms} | ${r.overLoop} | ${r.compileMs} | ${r.compiled} |`),
];
const summary = [
  '=== SUMMARY ===',
  `${TAG} SHORT-PROGS N=${N} (lower = better)`,
  ...table,
  ...lines,
  `RESULT ${bad ? 'FAIL' : 'OK'}`,
].join('\n');
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
process.exit(bad ? 1 : 0);
