// item WASI-FREEZE: a WebAssembly program of the guest (here /bin/sh = dash) must live through a page whose main thread is
// blocked for more than sw.js's 30 s answer limit (a lost graphics process did that for 76 s in CI; iOS stops a page in the
// background the same way), and no call may be lost or made twice.
// Two loops run in the WebAssembly shell: a slow one (it is waiting inside a call) and a fast one (always calling).
// usage: BROWSER=chromium|webkit node tests/wasi-freeze.mjs   (BLOCK_S = seconds blocked, 76)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pw = await import(process.env.PW || 'playwright');
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/',
  TSK_PASS = '1x00000000000000000000BB';
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};
const root = process.cwd(),
  PORT = +(process.env.PORT || 8197);
const srv = http
  .createServer((req, res) => {
    const u = new URL(req.url, 'http://x'),
      p = path.join(root, decodeURIComponent(u.pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    const size = fs.statSync(p).size,
      h = {
        'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const a = m[1] ? +m[1] : size - +m[2],
        b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
      fs.createReadStream(p, { start: a, end: b }).pipe(res);
    } else {
      res.writeHead(200, { ...h, 'content-length': size });
      fs.createReadStream(p).pipe(res);
    }
  })
  .listen(PORT);
const BROWSER = process.env.BROWSER || 'chromium',
  BLOCK_S = +(process.env.BLOCK_S || 76);
const checks = [];
let err = '';
const ok = (name, pass, i) => {
  checks.push(!!pass);
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${i}`);
};
const ctx = await pw[BROWSER].launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'wasifreeze-')), {
  headless: process.env.HEADED !== '1',
  viewport: { width: 1200, height: 900 },
});
const p = ctx.pages()[0] || (await ctx.newPage());
const died = [];
p.on('console', (m) => {
  const t = m.text();
  // "after 0 calls, try 1..3": WebKit refused the Worker for a moment and inkwasi.js starts it again (CATUP-RETRY): not a death
  if (/ended without exit/.test(t) && !/after 0 calls, try [1-3]$/.test(t.trim())) died.push(t.slice(0, 160));
  if (/inkwasi|inksh/.test(t)) console.log('LOG', t.slice(0, 200));
});
p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 200)));
// wrapped rows are joined, so a long line reads as one line
const screen = () =>
  p.evaluate(() => {
    const b = term.buffer.active;
    let s = '';
    for (let i = 0; i < b.length; i++) {
      const l = b.getLine(i);
      if (!l) continue;
      s += (l.isWrapped || i === 0 ? '' : '\n') + l.translateToString(true);
    }
    return s + '\n';
  });
let n = 0;
async function run(cmd, ms) {
  // the end marker is built by the shell, so the typed line never matches it
  const k = ++n,
    t0 = Date.now();
  await p.evaluate(() => term.clear());
  await p.evaluate((t) => send(t), `clear; ${cmd}; echo CT${k}-$((1+1))E\r`);
  let out = '';
  for (;;) {
    out = await screen();
    if (out.includes(`CT${k}-2E`) || Date.now() - t0 > ms) break;
    await p.waitForTimeout(2000);
  }
  return {
    out: out.slice(0, Math.max(0, out.indexOf(`CT${k}-2E`)) || undefined),
    s: Math.round((Date.now() - t0) / 1000),
    done: out.includes(`CT${k}-2E`),
  };
}

const LOOPS = { slow: 'sleep 5', fast: ':' };
const wasmShells = async () =>
  ((await run('ps -o args | grep "/tmp/wf-[a-z]*[.]sh" | sed "s/^/PS /"', 30000)).out || '')
    .split('\n')
    .filter((l) => /^PS .*inkwasi \/bin\/sh/.test(l)).length;
const look = async () => {
  // lines written so far, lines out of order (lost or doubled), per loop
  const o = (
      await run(
        `for l in slow fast; do echo "$l $(awk '$1!=NR{b++} END{printf "n=%d bad=%d", NR, b}' /tmp/wf-$l.log)"; done`,
        60000,
      )
    ).out,
    r = {};
  for (const l of Object.keys(LOOPS)) {
    const m = new RegExp(`${l} n=(\\d+) bad=(\\d+)`).exec(o) || [];
    r[l] = { n: +m[1], bad: +m[2] };
  }
  return r;
};
try {
  await p.goto(
    `http://localhost:${PORT}/index.html?engine=unkernel&wisp=${encodeURIComponent(CI_RELAY)}&tsk=${TSK_PASS}`,
  );
  await p.evaluate(() => {
    if (!w) $('start').click();
  });
  await p.waitForFunction(() => !!w && bootTail === null, null, { timeout: 280000, polling: 500 });
  await p.waitForTimeout(3000);
  for (let i = 0; i < 20 && !(await run('echo READY$((40+2))', 20000)).out?.includes('READY42'); i++)
    await p.waitForTimeout(2000);
  console.log('crossOriginIsolated', await p.evaluate(() => crossOriginIsolated));
  for (const [l, body] of Object.entries(LOOPS))
    await run(
      `printf 'trap "" HUP PIPE INT TERM\ni=0\nwhile [ ! -e /tmp/wf-stop ]; do i=$((i+1)); echo $i; ${body}; done\n' > /tmp/wf-${l}.sh; ` +
        `echo 'echo end > /tmp/wf-${l}.end' >> /tmp/wf-${l}.sh`,
      30000,
    );
  // /bin/sh is BusyBox until the WebAssembly shell is ready: start again until both loops run in it, or the test proves nothing
  let n = 0;
  for (let k = 0; k < 20 && n < 2; k++) {
    await run(
      'rm -f /tmp/wf-stop /tmp/wf-*.end; for l in slow fast; do setsid sh /tmp/wf-$l.sh > /tmp/wf-$l.log 2>&1 < /dev/null & done; sleep 1',
      30000,
    );
    n = await wasmShells();
    if (n < 2) {
      await run('touch /tmp/wf-stop; sleep 6', 30000);
    }
  }
  ok('both loops run in the WebAssembly shell', n === 2, `${n} of 2`);
  if (n === 2) {
    await p.waitForTimeout(8000);
    const a = await look();
    const t0 = Date.now();
    await p.evaluate((ms) => {
      const t = Date.now();
      while (Date.now() - t < ms);
    }, BLOCK_S * 1000);
    console.log(`page blocked ${Math.round((Date.now() - t0) / 1000)} s`);
    await p.waitForTimeout(12000);
    const alive = await wasmShells(),
      b = await look();
    await p.waitForTimeout(12000);
    const c = await look();
    ok(
      'both programs are alive after the block',
      alive === 2 && !died.length,
      `${alive} of 2${died.length ? '; ' + died.join('; ') : ''}`,
    );
    for (const l of Object.keys(LOOPS)) {
      ok(
        `${l} loop goes on`,
        c[l].n > b[l].n && b[l].n > a[l].n,
        `lines before ${a[l].n}, after ${b[l].n}, 12 s later ${c[l].n}`,
      );
      ok(
        `${l} loop: no call lost or made twice`,
        c[l].n > 0 && c[l].bad === 0,
        `${c[l].bad} lines out of order in ${c[l].n}`,
      );
    }
    await run('touch /tmp/wf-stop; sleep 7', 30000);
    const e = (await run('echo ENDS=$(ls /tmp/wf-slow.end /tmp/wf-fast.end 2>/dev/null | wc -l)', 30000)).out;
    ok('both programs end by themselves when told to', /ENDS=2/.test(e), (e.match(/ENDS=\d/) || ['no answer'])[0]);
  }
} catch (e) {
  err = String((e && e.message) || e);
  console.log('ERROR', err);
}
const pass = !err && checks.length >= 7 && checks.every(Boolean);
console.log(
  `\n=== SUMMARY ===\nWASI-FREEZE [${BROWSER}] ` +
    `page blocked ${BLOCK_S} s: ${checks.filter(Boolean).length}/${checks.length} checks${err ? ', error: ' + err : ''}`,
);
console.log(pass ? 'RESULT OK' : 'RESULT FAIL');
await ctx.close();
srv.close();
process.exit(pass ? 0 : 1);
