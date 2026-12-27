// UPTIME-LOGS step 1 (docs/briefs/UPTIME-LOGS.md): realbench `logs` (awk | sort | uniq | grep on a 100,000-line log) on a
// fresh page, then after many short pipelines of catalog WebAssembly programs, then again; with what grows on the page side.
// The owner's iPad (26/12): 770 ms fresh, 3500 ms after hours up. This only measures (no fix).
// usage: BROWSER=chromium|webkit [AGE=1000] [REPS=3] node tests/uptime-logs.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = `[${process.env.CI ? 'CI' : 'container'}-${WK ? 'WebKit' : 'Chromium'}]`;
const PORT = +process.env.PORT || 8193;
const AGE = +(process.env.AGE ?? 1000); // pipelines of 4 catalog programs each in the ageing
const REPS = +(process.env.REPS ?? 3); // `logs` per age; the median counts
const root = process.cwd();
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};

const server = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.writeHead(404).end();
    const size = fs.statSync(p).size;
    const head = {
      ...REAL_HEADERS,
      'content-type': TYPES[path.extname(p)] || 'application/octet-stream',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!m) {
      res.writeHead(200, { ...head, 'content-length': size });
      return fs.createReadStream(p).pipe(res);
    }
    const a = m[1] ? +m[1] : size - +m[2];
    const b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { ...head, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
    fs.createReadStream(p, { start: a, end: b }).pipe(res);
  })
  .listen(PORT);

const say = (s) => console.log(s);
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
let bad = 0;
const results = [];
const check = (ok, what) => {
  if (!ok) bad++;
  results.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  say(results.at(-1));
};

// in the page before its own code: counts every Worker ever made and those still alive (terminate() ends one)
function countWorkers() {
  const W = self.Worker;
  self.__ul = { made: 0, ended: 0 };
  self.Worker = class extends W {
    constructor(...a) {
      super(...a);
      self.__ul.made++;
    }
    terminate() {
      self.__ul.ended++;
      return super.terminate();
    }
  };
}

const browser = await (WK ? pw.webkit : pw.chromium).launch(WK ? {} : { args: ['--enable-precise-memory-info'] });
try {
  const ctx = await browser.newContext();
  await ctx.addInitScript(countWorkers);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say(`[page error] ${e.message}`));
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0&swap=0&data=0`);
  await mustBeIsolated(p);
  await p.waitForFunction(() => !!w && bootTail === null && window.__uk?.vm && window.__uk.wasi !== 'starting', null, {
    timeout: 240000,
  });
  const guest = (cmd, timeout = 590000) =>
    p.evaluate(
      async ([c, t]) => {
        const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: t });
        return `${r.stdout}${r.stderr || ''}`;
      },
      [cmd, timeout],
    );
  const SH = '/usr/lib/inksoc/shx';
  const up = await guest(
    `i=0; while [ $i -lt 120 ]; do [ -x ${SH} ] && ${SH} -c "echo yes" && break; sleep 0.5; i=$((i+1)); done 2>&1`,
  );
  if (up.trim() !== 'yes') throw new Error(`the WebAssembly shell did not come: ${up.slice(0, 200)}`);
  // the same mklog and logs as realbench, taken from the script itself so they never drift
  const prep = await guest(
    "mkdir -p /tmp/ul && cd /tmp/ul && sed -n '/^mklog() {/,/^}/p;/^logs() {/,/^}/p' /usr/local/bin/realbench > f.sh && " +
      `${SH} -c '. ./f.sh; mklog' && wc -l < access.log`,
  );
  if (+prep.trim() !== 100000) throw new Error(`no access.log: ${prep.slice(0, 300)}`);
  const page = () =>
    p.evaluate(() => ({
      workersLive: self.__ul.made - self.__ul.ended,
      workersMade: self.__ul.made,
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    }));
  async function logs(name) {
    const ms = [];
    let out = '';
    for (let i = 0; i < REPS; i++) {
      const t0 = Date.now();
      out = await guest(`cd /tmp/ul && ${SH} -c '. ./f.sh; logs'`);
      ms.push(Date.now() - t0);
    }
    const r = { ms, med: median(ms), out, page: await page() };
    say(`${name}: logs ${ms.join(' / ')} ms, median ${r.med}; page ${JSON.stringify(r.page)}`);
    return r;
  }

  const fresh = await logs('fresh');
  check(
    /top visitors:/.test(fresh.out) && /bytes: \d+/.test(fresh.out),
    `logs gives its answer: ${fresh.out.split('\n').at(-2)}`,
  );
  const t0 = Date.now();
  for (let done = 0; done < AGE; done += 100)
    await guest(
      `cd /tmp/ul && i=0; while [ $i -lt ${Math.min(100, AGE - done)} ]; do ` +
        `${SH} -c "echo a b | awk '{ print \\$2 }' | sort | grep -c b" >/dev/null; i=$((i+1)); done`,
    );
  say(`aged by ${AGE} pipelines of 4 programs (${((Date.now() - t0) / Math.max(1, AGE)).toFixed(1)} ms each)`);
  const aged = await logs('aged');
  check(aged.out === fresh.out, 'logs gives the same answer aged');
  const x = aged.med / fresh.med;
  check(
    x <= 1.2,
    `aged logs within 1.2x of fresh: ${aged.med} vs ${fresh.med} ms = ${x.toFixed(2)}x ${TAG} (smaller is better)`,
  );
  say(
    `grew: live Workers ${fresh.page.workersLive} -> ${aged.page.workersLive}, made ${fresh.page.workersMade} -> ${aged.page.workersMade}` +
      `, heap ${fresh.page.heapMB} -> ${aged.page.heapMB} MB`,
  );
} catch (e) {
  check(false, `ERROR ${String(e?.stack || e).slice(0, 400)}`);
} finally {
  await browser.close();
  server.close();
}
say('=== SUMMARY ===');
for (const r of results) say(r);
say(`${TAG} UPTIME-LOGS: ${results.length - bad}/${results.length} checks OK`);
say(`RESULT ${bad ? 'FAIL' : 'OK'}`);
process.exitCode = bad ? 1 : 0;
