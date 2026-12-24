// item SHORT-PROGS (measure, manager 24/12): where a short program's start time goes, past the JIT's compile (3-6%, #694 8012231844).
// `true`, `ls /`, `grep x /etc/passwd`, `wc -l`, 50 times each, the catalog's WebAssembly (`coreutils NAME`, grep, wc) and BusyBox. Per program:
// the guest clock over the loop, and ?wasiprof=1's parts (WebAssembly only): before (Linux: shell, fork, exec, stub connects) | hello |
// start (Worker, module instantiate) | run (calls over the bridge) | end. BusyBox has no parts: it runs inside Linux.
// usage: BROWSER=webkit|chromium ROUNDS=3 node tests/short-progs.mjs   (repo root; PW = playwright path)
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const pw = await import(process.env.PW || 'playwright');
const WK = process.env.BROWSER !== 'chromium';
const ROUNDS = +(process.env.ROUNDS || 3);
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const root = process.cwd();
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
  const { size } = fs.statSync(file);
  const head = {
    ...REAL_HEADERS,
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m) {
    res.writeHead(200, { ...head, 'content-length': size });
    return fs.createReadStream(file).pipe(res);
  }
  const start = m[1] ? +m[1] : size - +m[2],
    end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
  fs.createReadStream(file, { start, end }).pipe(res);
});
await new Promise((f) => server.listen(8144, f));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'short-progs-'));
const ctx = await (WK ? pw.webkit : pw.chromium).launchPersistentContext(profile, {
  viewport: { width: 1400, height: 900 },
});
const page = ctx.pages()[0] || (await ctx.newPage());
page.on('dialog', (d) => d.accept().catch(() => {}));
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const screen = () =>
  page.evaluate(() => {
    const b = term.buffer.active;
    let s = '';
    for (let i = 0; i < b.length; i++) {
      const l = b.getLine(i);
      s += (l.isWrapped || !i ? '' : '\n') + l.translateToString(!b.getLine(i + 1)?.isWrapped);
    }
    return s;
  });
let marks = 0;
async function run(cmd, ms = 180000) {
  const k = ++marks;
  await page.evaluate(() => term.clear());
  await page.evaluate((t) => send(t), `${cmd}; echo SP${k}-$((1+1))E\r`);
  for (const t0 = Date.now(); ; await page.waitForTimeout(300)) {
    const out = await screen();
    if (out.includes(`SP${k}-2E`)) return out;
    if (Date.now() - t0 > ms) throw new Error(`no end of: ${cmd.slice(0, 60)}\n${out.trim().slice(-600)}`);
  }
}

// each command 50 times in a loop, the catalog's WebAssembly and BusyBox, after one run of each (install, first compile)
// [catalog WebAssembly, BusyBox]; `true` and `ls` by name are the shell's builtin and BusyBox, so the catalog's is `coreutils NAME`
const CMDS = {
  true: ['coreutils true', 'busybox true'],
  ls: ['coreutils ls / > /dev/null', 'busybox ls / > /dev/null'],
  grep: ['grep x /etc/passwd > /dev/null', 'busybox grep x /etc/passwd > /dev/null'],
  wc: ['wc -l /etc/passwd > /dev/null', 'busybox wc -l /etc/passwd > /dev/null'],
};
const HOW = ['wasm', 'busybox'];
const N = 50;
const rows = [];
let error = '',
  where = '';
try {
  // the CI relay: `apk add coreutils` (the catalog's) needs the network; grep is there from the start
  const relay = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/';
  await page.goto(`http://localhost:8144/index.html?engine=unkernel&wasiprof=1&wisp=${encodeURIComponent(relay)}`);
  await page.evaluate(() => {
    if (!w) $('start').click();
  });
  await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await mustBeIsolated(page);
  await page.waitForTimeout(20000); // PREINSTALL and the first refresh are over
  const add = await run(
    'for i in 1 2 3 4 5; do apk add -q coreutils > /tmp/apk.txt 2>&1 && break; tail -2 /tmp/apk.txt; sleep 5; done; ' +
      'ls -l /usr/local/bin/coreutils /usr/local/bin/wc && echo ADD-OK',
    900000,
  );
  if (!/ADD-OK/.test(add)) throw new Error('apk add coreutils: ' + add.trim().slice(-400));
  for (const [w, b] of Object.values(CMDS)) await run(`${w}; ${b}`, 600000);
  where = (
    await run(
      'for c in coreutils wc grep; do echo "WHERE $c=$(command -v $c) $(readlink -f $(command -v $c) 2>/dev/null)"; done',
    )
  )
    .split('\n')
    .filter((l) => l.startsWith('WHERE'))
    .map((l) => l.slice(6))
    .join(' | ');
  for (let r = 0; r < ROUNDS; r++)
    for (const [k, pair] of Object.entries(CMDS))
      for (const how of HOW) {
        const cmd = pair[HOW.indexOf(how)];
        const loop = `up() { cut -d' ' -f1 /proc/uptime; }; a=$(up); i=0; while [ $i -lt ${N} ]; do ${cmd}; i=$((i+1)); done; echo LX $a $(up)`;
        const t0 = Date.now(),
          out = await run(loop),
          wall = (Date.now() - t0) / N;
        const [, a, b] = /LX ([\d.]+) ([\d.]+)/.exec(out) || [];
        const p = [
          ...out.matchAll(
            /before ([\d.]+) .*?hello ([\d.]+) \| start ([\d.]+) .*?run ([\d.]+) \(([\d.]+) calls, ([\d.]+) ms each.*?\| end ([\d.]+)/g,
          ),
        ].pop();
        const row = {
          r,
          k,
          how,
          guest: a ? ((b - a) * 1000) / N : null,
          wall,
          parts: p
            ? { before: +p[1], hello: +p[2], start: +p[3], run: +p[4], calls: +p[5], callMs: +p[6], end: +p[7] }
            : null,
        };
        rows.push(row);
        console.log(JSON.stringify(row));
      }
} catch (e) {
  error = String(e?.stack || e).slice(0, 1500);
}
console.log('=== SUMMARY ===');
console.log(
  `SHORT-PROGS ${WK ? 'WebKit' : 'Chromium'} ${ctx.browser()?.version() || ''}, ${N} runs per loop, ` +
    `medians of ${ROUNDS} rounds, ms per program (smaller is better)`,
);
console.log(`resolved: ${where}`);
if (!error) {
  const m = (a) => (a.length ? median(a).toFixed(1) : '-');
  console.log(
    '| command | how | ms per program (guest clock) | before (Linux: shell, fork, exec, connect) | hello | ' +
      'start (Worker, instantiate) | run | calls | ms per call | end |',
  );
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const k of Object.keys(CMDS))
    for (const how of HOW) {
      const L = rows.filter((x) => x.k === k && x.how === how),
        P = L.filter((x) => x.parts).map((x) => x.parts);
      const g = (f) => m(P.map(f));
      console.log(
        `| ${k} | ${how} | ${m(L.map((x) => x.guest))} | ${g((x) => x.before)} | ${g((x) => x.hello)} | ` +
          `${g((x) => x.start)} | ${g((x) => x.run)} | ${g((x) => x.calls)} | ${g((x) => x.callMs)} | ${g((x) => x.end)} |`,
      );
    }
}
console.log(error ? `RESULT FAIL ${error}` : 'RESULT OK (measure)');
await ctx.close();
server.close();
process.exit(error ? 1 : 0);
