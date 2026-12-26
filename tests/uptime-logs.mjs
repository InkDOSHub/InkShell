// UPTIME-LOGS step 1: does realbench `logs` get slower the longer the page is up (iPad, app 538: 770-780 ms fresh, 3500 ms
// after ~3 h)? Times `logs` (the very function of overlay/usr/local/bin/realbench) on a fresh page, after many short
// WebAssembly runs, and after the page sat idle; next to it, what could grow on the page side (Workers, listeners, timers,
// the bridge's counters, JS heap and object counts on Chromium) and two controls (one short WebAssembly program, one ELF exec).
// usage: BROWSER=chromium|webkit [RUNS=5000] [LOOPS=100] [IDLE_MIN=30] [SCROLL=200000] node tests/uptime-logs.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const PORT = +process.env.PORT || 8191;
const RUNS = +(process.env.RUNS ?? 5000); // short WebAssembly programs (shx -c "echo x") in the per-run ageing
const LOOPS = +(process.env.LOOPS ?? 100); // whole `logs` runs in the per-run ageing (each ~12 WebAssembly programs)
const IDLE_MIN = +(process.env.IDLE_MIN ?? 30); // minutes the page sits idle in the per-time ageing
const SCROLL = +(process.env.SCROLL ?? 200000); // lines printed through the terminal in the last ageing
const REPS = 3;
const root = process.cwd();
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };

const server = http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.writeHead(404).end();
    const size = fs.statSync(p).size;
    const head = { ...REAL_HEADERS, 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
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

const lines = [];
let bad = 0;
const say = (s) => console.log(s);
function check(ok, what) {
  if (!ok) bad++;
  lines.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  say(lines.at(-1));
}

// in the page before its own code: counts of what the page makes and keeps (main thread only)
function counters() {
  const c = (self.__ul = { workers: 0, terminated: 0, listeners: 0, timeouts: 0, intervals: 0, channels: 0, ports: 0 });
  const W = self.Worker;
  self.Worker = class extends W {
    constructor(...a) {
      super(...a);
      c.workers++;
    }
    terminate() {
      c.terminated++;
      return super.terminate();
    }
  };
  const add = EventTarget.prototype.addEventListener,
    rem = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (...a) {
    c.listeners++;
    return add.apply(this, a);
  };
  EventTarget.prototype.removeEventListener = function (...a) {
    c.listeners--;
    return rem.apply(this, a);
  };
  const live = new Set();
  const st = self.setTimeout,
    ct = self.clearTimeout,
    si = self.setInterval,
    ci = self.clearInterval;
  self.setTimeout = function (f, ...a) {
    const id = st.call(self, (...x) => (live.delete(id), typeof f === 'function' ? f(...x) : 0), ...a);
    live.add(id);
    c.timeouts = live.size;
    return id;
  };
  self.clearTimeout = (id) => (live.delete(id), (c.timeouts = live.size), ct.call(self, id));
  self.setInterval = function (...a) {
    c.intervals++;
    return si.apply(self, a);
  };
  self.clearInterval = (id) => (c.intervals--, ci.call(self, id));
  const B = self.BroadcastChannel;
  if (B)
    self.BroadcastChannel = class extends B {
      constructor(...a) {
        super(...a);
        c.channels++;
      }
    };
  const M = self.MessageChannel;
  self.MessageChannel = class extends M {
    constructor() {
      super();
      c.ports++;
    }
  };
  self.__ulLive = () => live.size;
}

const browser = await (WK ? pw.webkit : pw.chromium).launch(WK ? {} : { args: ['--js-flags=--expose-gc', '--enable-precise-memory-info'] });
const res = {};
try {
  const ctx = await browser.newContext();
  await ctx.addInitScript(counters);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
  const cdp = WK ? null : await ctx.newCDPSession(p);
  await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&net=0&swap=0&data=0`);
  await mustBeIsolated(p);
  await p.waitForFunction(() => !!w && bootTail === null && window.__uk?.vm && window.__uk.wasi !== 'starting', null, { timeout: 240000 });
  const guest = (cmd, timeout = 590000) =>
    p.evaluate(
      async ([c, t]) => {
        const t0 = performance.now();
        const r = await window.__uk.vm.exec('/bin/busybox', ['sh', '-c', c], { user: 'root', timeout: t });
        return { out: `${r.stdout}${r.stderr || ''}`, ms: performance.now() - t0 };
      },
      [cmd, timeout],
    );
  const SH = '/usr/lib/inksoc/shx';
  const up = await guest(`i=0; while [ $i -lt 120 ]; do [ -x ${SH} ] && ${SH} -c "echo yes" && break; sleep 0.5; i=$((i+1)); done 2>&1`);
  if (up.out.trim() !== 'yes') throw new Error(`the WebAssembly shell did not come: ${up.out.slice(0, 200)}`);
  // the programs realbench installs on InkShell for `logs` (catalog builds of awk, sort, grep, uniq/head)
  const inst = await guest(`for x in onetrue-awk:awk sort:sort grep:grep coreutils:wc; do [ -x /usr/local/bin/\${x#*:} ] || /usr/local/bin/apk add -q \${x%%:*} </dev/null 2>&1 | tail -n 2; done; command -v awk sort grep uniq head`);
  say('programs: ' + inst.out.replace(/\s+/g, ' '));
  await guest(
    `mkdir -p /tmp/ul && sed -n '/^ck=$/,/^}/p;/^mklog()/,/^}/p;/^logs()/,/^}/p' /usr/local/bin/realbench > /tmp/ul/fn.sh && cat > /tmp/ul/one.sh <<'EOF'
cd /tmp/ul && . ./fn.sh
s=$(now); out=$(logs 2>&1); e=$(now)
case $out in *'bytes: '[0-9]*) echo "LOGS-OK $((e - s)) $ck" ;; *) echo "LOGS-BAD $(printf '%s' "$out" | tail -n 2 | tr '\\n' ' ')" ;; esac
EOF`,
  );

  const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  // the page's clock; next to it realbench's own clock (now()), as the iPad command reads it
  const gms = [];
  async function logsMs() {
    const t = [];
    for (let i = 0; i < REPS; i++) {
      const r = await guest('sh /tmp/ul/one.sh');
      const m = /LOGS-OK (\d+) (\w*)/.exec(r.out);
      if (!m) throw new Error('logs failed: ' + r.out.slice(0, 200));
      t.push(Math.round(r.ms));
      gms.push(`${m[1]}(${m[2]})`);
    }
    return t;
  }
  // the same, typed into the page's terminal (xterm): what the owner does on the iPad
  const tail = () =>
    p.evaluate(() => {
      const b = term.buffer.active,
        end = b.baseY + b.cursorY;
      let s = '';
      for (let i = Math.max(0, end - 8); i <= end; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n';
      return s;
    });
  let tagN = 0;
  async function typed(cmd, ms) {
    const tag = `ul-${++tagN}-done`;
    const t0 = Date.now();
    await p.evaluate((t) => send(t), `${cmd}; echo ul-$((${tagN}+0))-done\r`);
    for (;;) {
      if ((await tail()).includes(tag)) return Date.now() - t0;
      if (Date.now() - t0 > ms) throw new Error(`no ${tag} in the terminal: ${(await tail()).slice(-300)}`);
      await p.waitForTimeout(20);
    }
  }
  async function termMs() {
    const t = [];
    for (let i = 0; i < REPS; i++) t.push(await typed('sh /tmp/ul/one.sh >/dev/null', 120000));
    return { term: t, termMed: median(t), termEcho: await typed('true', 30000) };
  }
  // controls: 100 short WebAssembly programs, and 100 ELF execs (BusyBox), ms each (page clock)
  async function controls() {
    const a = await guest(`i=0; while [ $i -lt 100 ]; do ${SH} -c "echo x" >/dev/null; i=$((i+1)); done`);
    const b = await guest(`i=0; while [ $i -lt 100 ]; do /bin/busybox true; i=$((i+1)); done`);
    return { wasm: +(a.ms / 100).toFixed(1), elf: +(b.ms / 100).toFixed(1) };
  }
  async function state() {
    const s = await p.evaluate(() => {
      if (self.gc) self.gc();
      const k = self.__ul || {};
      const st = window.__uk.inkwasi || {};
      return {
        workersMade: k.workers,
        terminated: k.terminated,
        listeners: k.listeners,
        timeouts: k.timeouts,
        intervals: k.intervals,
        channels: k.channels,
        ports: k.ports,
        programs: st.programs,
        children: st.children,
        cached: st.cached,
        running: st.running,
        heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1e6).toFixed(1) : null,
      };
    });
    s.workersLive = p.workers().length;
    if (cdp) {
      // object counts on the main thread (Chromium): what a finished program could leave behind
      const count = async (proto) => {
        const { result } = await cdp.send('Runtime.evaluate', { expression: proto });
        const q = await cdp.send('Runtime.queryObjects', { prototypeObjectId: result.objectId });
        const n = await cdp.send('Runtime.callFunctionOn', { objectId: q.objects.objectId, functionDeclaration: 'function () { return this.length; }', returnByValue: true });
        return n.result.value;
      };
      for (const [k, e] of Object.entries({ maps: 'Map.prototype', sets: 'Set.prototype', arrays: 'Array.prototype', promises: 'Promise.prototype', functions: 'Function.prototype', u8: 'Uint8Array.prototype', ports: 'MessagePort.prototype' }))
        s['n_' + k] = await count(e).catch(() => null);
    }
    return s;
  }
  async function phase(name) {
    const t = await logsMs();
    const tm = await termMs();
    const c = await controls();
    const s = await state();
    s.xtermLines = await p.evaluate(() => term.buffer.active.length);
    res[name] = { logs: t, med: median(t), ...tm, ...c, ...s };
    say(`${name}: logs ms ${t.join('/')} (median ${median(t)}; realbench clock ${gms.splice(0).join('/')}), typed in the terminal ${tm.term.join('/')} (a bare command ${tm.termEcho}), one wasm ${c.wasm} ms, one ELF ${c.elf} ms | ${JSON.stringify(s)}`);
  }

  // the terminal's shell is up (its prompt answers)
  await typed('true', 120000);
  await phase('fresh');
  // ageing per run: whole `logs` runs, then many short programs
  let t0 = Date.now();
  await guest(`cd /tmp/ul && . ./fn.sh; i=0; while [ $i -lt ${LOOPS} ]; do logs >/dev/null 2>&1; i=$((i+1)); done`);
  const loopMs = Date.now() - t0;
  t0 = Date.now();
  for (let done = 0; done < RUNS; done += 500)
    await guest(`i=0; while [ $i -lt ${Math.min(500, RUNS - done)} ]; do ${SH} -c "echo x" >/dev/null; i=$((i+1)); done`);
  say(`aged by ${LOOPS} logs runs (${Math.round(loopMs / Math.max(1, LOOPS))} ms each) and ${RUNS} short programs (${((Date.now() - t0) / Math.max(1, RUNS)).toFixed(1)} ms each)`);
  await phase('runs');
  // ageing per time: the page idle, the shell open
  for (let m = 0; m < IDLE_MIN; m += 5) {
    await p.waitForTimeout(Math.min(5, IDLE_MIN - m) * 60000);
    say(`idle ${Math.min(m + 5, IDLE_MIN)} min: ${JSON.stringify(await p.evaluate(() => ({ ...self.__ul, live: self.__ulLive?.() })))}`);
  }
  await phase('idle');
  // ageing by the terminal: 200,000 lines and colored ones through the real xterm (its scrollback keeps the last 5000)
  t0 = Date.now();
  const scrollMs = await typed(`seq 1 ${SCROLL}; i=0; while [ $i -lt 3000 ]; do printf '\\033[3%dmcolor line %d\\033[0m\\n' $((i % 8)) $i; i=$((i+1)); done`, 1500000);
  say(`${SCROLL} + 3000 colored lines through the terminal in ${scrollMs} ms`);
  await phase('scroll');

  const f = res.fresh.med;
  const ft = res.fresh.termMed;
  for (const k of ['runs', 'idle', 'scroll'])
    lines.push(`INFO ${k}: logs ${res[k].med} ms vs fresh ${f} ms = ${(res[k].med / f).toFixed(2)}x, typed ${res[k].termMed} vs ${ft} ms = ${(res[k].termMed / ft).toFixed(2)}x (1.2x = limit); one wasm ${res.fresh.wasm} -> ${res[k].wasm} ms, one ELF ${res.fresh.elf} -> ${res[k].elf} ms`);
  const grow = Object.keys(res.scroll).filter((k) => typeof res.fresh[k] === 'number' && typeof res.scroll[k] === 'number' && !['med', 'termMed', 'wasm', 'elf'].includes(k));
  lines.push('INFO fresh -> runs -> idle -> scroll: ' + grow.map((k) => `${k} ${res.fresh[k]}/${res.runs[k]}/${res.idle[k]}/${res.scroll[k]}`).join(', '));
  for (const k of ['runs', 'idle', 'scroll']) {
    check(res[k].med <= 1.2 * f, `logs after ageing (${k}) within 1.2x of fresh: ${res[k].med} vs ${f} ms`);
    check(res[k].termMed <= 1.2 * ft, `logs typed in the terminal after ageing (${k}) within 1.2x of fresh: ${res[k].termMed} vs ${ft} ms`);
  }
} catch (e) {
  check(false, `stopped: ${String(e?.message || e).slice(0, 300)}`);
}
await browser.close();
server.close();
const summary = ['=== SUMMARY ===', `${TAG} UPTIME-LOGS runs=${RUNS} loops=${LOOPS} idle=${IDLE_MIN}min scroll=${SCROLL}`, ...lines, `RESULT ${bad ? 'FAIL' : 'OK'}`].join('\n');
say(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
process.exit(bad ? 1 : 0);
