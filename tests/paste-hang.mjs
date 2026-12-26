// UPTIME-LOGS, paste repro (owner's iPad 26/12: a tab up for hours stopped taking any command after a big paste of an old log;
// only a reload brought it back). Pastes text into the page's terminal the way a person does (xterm's paste, plus typed-in text
// on the textarea) on a fresh page and after thousands of short WebAssembly programs, and checks that the page and the shell
// still answer. A pasted log can only look hung (an open quote waits for its end), so every paste is followed by ^C ^C and a
// marker command: a hang is a page that stops answering, or a shell that never prints the marker again.
// usage: BROWSER=chromium|webkit [RUNS=5000] node tests/paste-hang.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { REAL_HEADERS, mustBeIsolated } from './real-headers.mjs';

const pwm = await import(process.env.PW || 'playwright');
const pw = pwm.chromium ? pwm : pwm.default;
const WK = process.env.BROWSER === 'webkit';
const TAG = WK ? '[CI-WebKit]' : '[CI-Chromium]';
const PORT = +process.env.PORT || 8192;
const RUNS = +(process.env.RUNS ?? 5000); // short WebAssembly programs (shx -c "echo x") in the ageing
const REPS = +(process.env.REPS ?? 3); // paste (a) per age, for its time
const DONE_MS = +(process.env.DONE_MS ?? 300000); // a paste's own marker line
const ALIVE_MS = 60000; // the marker after ^C ^C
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

const lines = [];
let bad = 0;
const say = (s) => console.log(s);
function check(ok, what) {
  if (!ok) bad++;
  lines.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  say(lines.at(-1));
}
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

// in the page before its own code: the longest gap between animation frames since the last read (a frozen main thread)
function frames() {
  let last = 0;
  self.__phGap = 0;
  const tick = (t) => {
    if (last) self.__phGap = Math.max(self.__phGap, t - last);
    last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const browser = await (WK ? pw.webkit : pw.chromium).launch(WK ? {} : { args: ['--enable-precise-memory-info'] });
const res = {};
try {
  const ctx = await browser.newContext();
  await ctx.addInitScript(frames);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => say('[page error] ' + e.message));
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

  // does the page answer at all (a frozen main thread never runs the evaluate)
  const alive = () =>
    Promise.race([p.evaluate(() => 1).then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))]);
  const screen = () =>
    p.evaluate(() => {
      const b = term.buffer.active,
        end = b.baseY + b.cursorY;
      let s = '';
      for (let i = Math.max(0, end - 12); i <= end; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\n';
      return s;
    });
  // a marker printed by the shell: `echo m-$((N+0))` shows m-N only as output, never as the typed command line
  let tagN = 0;
  async function waitTag(tag, ms) {
    // the marker as output: alone, or after a prompt that does not end its line (bash with BusyBox's PS1)
    const re = new RegExp(`(^|[\\s\\]])${tag}$`);
    const t0 = Date.now();
    for (;;) {
      if ((await screen()).split('\n').some((l) => re.test(l.trimEnd()))) return Date.now() - t0;
      if (Date.now() - t0 > ms) return -1;
      await p.waitForTimeout(25);
    }
  }
  async function typed(cmd, ms) {
    const n = ++tagN;
    await p.evaluate((t) => send(t), `${cmd}; echo m-$((${n}+0))\r`);
    return waitTag(`m-${n}`, ms);
  }

  // (a) harmless lines, (c) ten times as many; (b) a real terminal log, made here on the fresh page
  const echoes = (kb) => {
    let s = '',
      i = 0;
    while (s.length < kb * 1024) s += `echo pasted line ${++i} abcdefghijklmnopqrstuvwxyz0123456789\n`;
    return s;
  };
  const A = echoes(10),
    C = echoes(100);
  if ((await typed('true', 120000)) < 0)
    throw new Error('the terminal shell does not answer: ' + (await screen()).slice(-300));
  const LOGCMD = [
    'cd /tmp && mkdir -p ph && cd ph',
    'uname -a; cat /etc/os-release; df -h; free',
    'ls -la / /etc /usr/lib | head -n 80',
    "ps | head -n 20; grep -c '' /proc/meminfo; head -n 20 /proc/meminfo",
    'printf "%s\\n" "a \'quoted\' word" \'say "hi"\' "x | y > z" "(sub) {grp} \\$HOME"',
    'mount; head -n 12 /proc/cpuinfo; env | sort | head -n 20',
  ];
  // no command that lists bare program names (`apk info`, `ls /usr/bin`): a pasted `nano` or `less` line opens that program,
  // which takes the keys (^C does not leave nano): the terminal waits on it, the page is not hung
  for (const c of LOGCMD) await typed(`${c} 2>&1`, 120000);
  const B0 = await p.evaluate(() => {
    const b = term.buffer.active,
      out = [];
    for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
    return out.join('\n');
  });
  // the last ~10 KB of what the screen showed, from a line start; the `> z` and `$HOME` lines are as they came
  const B = B0.slice(B0.indexOf('\n', B0.length - 10 * 1024) + 1).replace(/\n{2,}/g, '\n') + '\n';
  await typed('clear', 30000);

  // one paste, then: the page answers, its own end marker comes (or not: an open quote), ^C ^C, and the alive marker comes
  async function paste(name, text, how) {
    const n = ++tagN;
    const body = `${text}\necho m-$((${n}+0))\n`;
    await p.evaluate(() => (self.__phGap = 0));
    const heap0 = await p.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
    const t0 = Date.now();
    if (how === 'insert') {
      // typed into xterm's textarea, a line at a time and Enter (insertText drops the line breaks); 160 ms apart, because the
      // page drops an Enter within 150 ms of the last one (app/keys.js: iOS can send two for one tap)
      await p.focus('.xterm-helper-textarea');
      for (const l of body.split('\n').filter(Boolean)) {
        await p.keyboard.insertText(l);
        await p.keyboard.press('Enter');
        await p.waitForTimeout(160);
      }
    } else await p.evaluate((t) => term.paste(t), body);
    const pasteMs = Date.now() - t0;
    const live1 = await alive();
    const doneMs = await waitTag(`m-${n}`, DONE_MS);
    if (doneMs < 0) say(`${name}: no end marker; screen: ${JSON.stringify((await screen()).slice(-600))}`);
    await p.evaluate(() => send('\x03'));
    await p.waitForTimeout(300);
    await p.evaluate(() => send('\x03'));
    const aliveMs = await typed('true', ALIVE_MS);
    if (process.env.DBG) say(`${name}: after ^C screen: ${JSON.stringify((await screen()).slice(-600))}`);
    const live2 = await alive();
    const st = live2
      ? await p.evaluate(
          (h0) => ({
            gapMs: Math.round(self.__phGap),
            heapMB: performance.memory ? +((performance.memory.usedJSHeapSize - h0) / 1e6).toFixed(1) : null,
            xtermLines: term.buffer.active.length,
          }),
          heap0,
        )
      : {};
    const r = {
      name,
      kb: +(text.length / 1024).toFixed(1),
      how,
      pasteMs,
      live1,
      doneMs,
      aliveMs,
      live2,
      workers: p.workers().length,
      ...st,
    };
    say(
      `${name}: ${JSON.stringify(r)}${aliveMs < 0 ? ' | screen: ' + JSON.stringify((await screen().catch(() => '')).slice(-400)) : ''}`,
    );
    // a pasted `bash` line leaves a nested bash: leave it, so every paste starts in the terminal's own shell
    for (let i = 0; i < 4 && (await typed('[ -z "$BASH_VERSION" ]', 5000)) < 0; i++) {
      await p.evaluate(() => send('\x03'));
      await p.evaluate(() => send('exit\r'));
      r.left = i + 1;
    }
    await typed('clear', 30000);
    return r;
  }
  async function age(name) {
    const r = { a: [] };
    for (let i = 0; i < REPS; i++) r.a.push(await paste(`${name} a${i + 1}`, A, 'paste'));
    r.ai = await paste(`${name} a-typed`, A, 'insert');
    r.b = await paste(`${name} b`, B, 'paste');
    r.c = await paste(`${name} c`, C, 'paste');
    r.aMed = median(r.a.map((x) => (x.doneMs < 0 ? Infinity : x.doneMs)));
    res[name] = r;
  }

  await age('fresh');
  const t0 = Date.now();
  for (let done = 0; done < RUNS; done += 500)
    await guest(
      `i=0; while [ $i -lt ${Math.min(500, RUNS - done)} ]; do ${SH} -c "echo x" >/dev/null; i=$((i+1)); done`,
    );
  say(`aged by ${RUNS} short programs (${((Date.now() - t0) / Math.max(1, RUNS)).toFixed(1)} ms each)`);
  await age('runs');

  for (const r of Object.values(res))
    for (const x of [...r.a, r.ai, r.b, r.c])
      check(
        x.live1 && x.live2 && x.aliveMs >= 0,
        `${x.name} (${x.kb} KB, ${x.how}): page answers and the shell prints again ` +
          `(paste ${x.pasteMs} ms, then its end marker ${x.doneMs} ms, after ^C ${x.aliveMs} ms, longest frame gap ${x.gapMs} ms)`,
      );
  const f = res.fresh.aMed,
    a = res.runs.aMed;
  check(
    a <= 1.2 * f,
    `paste (a) aged within 1.2x of fresh, paste to its end marker: ${a} vs ${f} ms = ${(a / f).toFixed(2)}x (smaller is better)`,
  );
  lines.push(
    `INFO b = the last ${res.fresh.b.kb} KB of a real terminal log (prompts, quotes, pipes, '>'); c = ${res.fresh.c.kb} KB of echo lines`,
  );
} catch (e) {
  check(false, `stopped: ${String(e?.message || e).slice(0, 300)}`);
}
await browser.close();
server.close();
const summary = ['=== SUMMARY ===', `${TAG} PASTE-HANG runs=${RUNS}`, ...lines, `RESULT ${bad ? 'FAIL' : 'OK'}`].join(
  '\n',
);
say(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`);
process.exit(bad ? 1 : 0);
