// item FILE-CALLS (measure): where the time of one Linux call of a WebAssembly program goes, on the page the real site serves.
//   floor     the two wake-ups alone (Atomics), with no Linux behind them: answered by the page, as today, or by a Worker
//   by call   ?wasiprof=1, 20 programs of 300 calls: program -> page | page -> Linux -> page | page -> program
//   BusyBox   the same loop in the guest's own sh, which needs no bridge (the shell's own work is in it)
// usage: BROWSER=webkit|chromium ROUNDS=3 node tests/call-cost.mjs   (repo root; PW = playwright path)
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
await new Promise((f) => server.listen(8143, f));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'call-cost-'));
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
  await page.evaluate((t) => send(t), `${cmd}; echo CC${k}-$((1+1))E\r`);
  for (const t0 = Date.now(); ; await page.waitForTimeout(300)) {
    const out = await screen();
    if (out.includes(`CC${k}-2E`)) return out;
    if (Date.now() - t0 > ms) throw new Error(`no end of: ${cmd.slice(0, 60)}\n${out.trim().slice(-600)}`);
  }
}

/** ms per question and answer with nothing behind them; `inWorker`: a Worker answers, asleep in Atomics.wait, not the page. */
const floor = (inWorker) =>
  page.evaluate(async (inWorker) => {
    const url = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const N = 3000,
      sab = new SharedArrayBuffer(8),
      ctl = new Int32Array(sab);
    const asker = new Worker(
      url(`onmessage = (e) => { const c = new Int32Array(e.data); const t = performance.now();
        for (let i = 0; i < ${N}; i++) { Atomics.store(c, 0, 1); Atomics.notify(c, 0);
          while (Atomics.load(c, 0) !== 2) Atomics.wait(c, 0, 1, 1000); Atomics.store(c, 0, 0); }
        const ms = performance.now() - t; Atomics.store(c, 1, 1); Atomics.store(c, 0, 1); Atomics.notify(c, 0); postMessage(ms / ${N}); };`),
    );
    const answer = new Promise((f) => (asker.onmessage = (e) => f(e.data)));
    let other;
    if (inWorker) {
      other = new Worker(
        url(`onmessage = (e) => { const c = new Int32Array(e.data); postMessage(0);
          for (;;) { const s = Atomics.load(c, 0); if (Atomics.load(c, 1)) return;
            if (s !== 1) { Atomics.wait(c, 0, s, 1000); continue; }
            Atomics.store(c, 0, 2); Atomics.notify(c, 0); } };`),
      );
      const up = new Promise((f) => (other.onmessage = f));
      other.postMessage(sab);
      await up;
    }
    asker.postMessage(sab);
    while (!inWorker && !Atomics.load(ctl, 1)) {
      const s = Atomics.load(ctl, 0);
      if (s !== 1) {
        const r = Atomics.waitAsync(ctl, 0, s, 1000);
        if (r.async) await r.value;
        continue;
      }
      Atomics.store(ctl, 0, 2);
      Atomics.notify(ctl, 0);
    }
    const ms = await answer;
    asker.terminate();
    other?.terminate();
    return ms;
  }, inWorker);

const LOOP = {
  'stat, no such file': '[ -e /tmp/none$i ]',
  'open and read a small file': ': < /etc/hostname',
  'echo to an open file (>&3)': 'echo >&3',
};
const rows = Object.fromEntries(Object.keys(LOOP).map((k) => [k, []]));
const floors = { page: [], worker: [] },
  linux = Object.fromEntries(Object.keys(LOOP).map((k) => [k, []]));
let error = '';
try {
  await page.goto('http://localhost:8143/index.html?engine=unkernel&wisp=off&wasiprof=1');
  await page.evaluate(() => {
    if (!w) $('start').click();
  });
  await page.waitForFunction(() => !!w && bootTail === null, null, { timeout: 240000, polling: 500 });
  await mustBeIsolated(page);
  await page.waitForTimeout(20000); // PREINSTALL and the first refresh are over
  for (const [k, body] of Object.entries(LOOP)) {
    const file = `/tmp/loop-${k.replace(/\W+/g, '-')}.sh`;
    const text = `exec 3> /tmp/out.bin\ni=0\nwhile [ $i -lt 300 ]; do ${body}; i=$((i+1)); done 2> /dev/null\n`;
    await page.evaluate(([name, t]) => w.postMessage({ type: 'put', name, file: new File([t], 'x.sh') }), [file, text]);
  }
  await page.waitForTimeout(2000);
  await run('ls -l /bin/sh /tmp/loop-*');
  console.log((await screen()).trim());
  for (let r = 0; r < ROUNDS; r++) {
    floors.page.push(await floor(false));
    floors.worker.push(await floor(true));
    for (const k of Object.keys(LOOP)) {
      const file = `/tmp/loop-${k.replace(/\W+/g, '-')}.sh`;
      const one = await run(
        `a=$(cut -d' ' -f1 /proc/uptime); busybox sh ${file}; busybox sh ${file}; busybox sh ${file}; busybox sh ${file}; b=$(cut -d' ' -f1 /proc/uptime); echo LX $a $b`,
      );
      const [, a, b] = /LX ([\d.]+) ([\d.]+)/.exec(one);
      linux[k].push(((b - a) * 1000) / 1200);
      // 40 programs: some of the first block's 20 belong to what ran before, the last whole block is this loop only
      const out = await run(`for n in $(busybox seq 45); do sh ${file}; done`);
      const wakes = [...out.matchAll(/Worker->page ([\d.]+) ms, page->Worker ([\d.]+) ms/g)].pop();
      const parts = [...out.matchAll(/run ([\d.]+) \(([\d.]+) calls, ([\d.]+) ms each/g)].pop();
      const nr = [...out.matchAll(/x86 nr x count\): ([\dx. ]+)/g)].pop()?.[1].trim();
      if (!wakes || !parts) throw new Error('no wasiprof lines: ' + out.trim().slice(-500));
      rows[k].push({ to: +wakes[1], back: +wakes[2], run: +parts[1], calls: +parts[2], bridge: +parts[3], nr });
      console.log(`round ${r + 1} ${k}: ${JSON.stringify(rows[k].at(-1))} linux ${linux[k].at(-1).toFixed(3)}`);
    }
  }
} catch (e) {
  error = String(e?.stack || e).slice(0, 1500);
}
console.log('=== SUMMARY ===');
console.log(
  `CALL-COST ${WK ? 'WebKit' : 'Chromium'} ${ctx.browser()?.version() || ''}, medians of ${ROUNDS} rounds, ms, smaller is better`,
);
if (!error) {
  const m = (a) => median(a).toFixed(3);
  console.log(`two wake-ups alone: answered by the page ${m(floors.page)} | by a Worker ${m(floors.worker)}`);
  console.log('one turn of the loop (300 turns per program):');
  console.log(
    '| loop | calls | ms | the same in BusyBox sh | calls by number (x86), per program |\n|---|---|---|---|---|',
  );
  for (const [k, list] of Object.entries(rows)) {
    const g = (f) => median(list.map(f)).toFixed(2);
    console.log(
      `| ${k} | ${g((x) => x.calls / 300)} | ${g((x) => x.run / 300)} | ${m(linux[k])} | ${list.at(-1).nr} |`,
    );
  }
  console.log('one call:');
  console.log('| loop | ms | program -> page | page -> Linux -> page | page -> program | program itself |');
  console.log('|---|---|---|---|---|---|');
  for (const [k, list] of Object.entries(rows)) {
    const g = (f) => median(list.map(f)).toFixed(2);
    const all = (x) => x.run / x.calls;
    const own = (x) => all(x) - x.to - x.bridge - x.back;
    console.log(`| ${k} | ${g(all)} | ${g((x) => x.to)} | ${g((x) => x.bridge)} | ${g((x) => x.back)} | ${g(own)} |`);
  }
}
console.log(error ? `RESULT FAIL ${error}` : 'RESULT OK (measure)');
await ctx.close();
server.close();
process.exit(error ? 1 : 0);
