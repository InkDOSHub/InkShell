// X86-WINE-PAGE step 4: x86jit's Wine memory mode (X86_MEM=wine) on the page path, in the InkShell page.
// Part 1 (always): tests/bin/winepage-x86 (source winepage-x86.c) under x86run with and without X86_MEM=wine: Wine-like
// maps, fork with them, and fork+execve / posix_spawn / vfork+execve of an x86 ELF (in Wine mode it must stay on
// x86jit, in Wine mode). Part 2 (WINE_TAR=file.tar.gz, a trimmed Alpine x86_64 Wine sysroot made by the caller, never in
// the repository): `wine cmd /c echo` under x86run in Wine mode, with the time, the browser's RSS, the x86 processes and
// the last lines of Wine's output (how far it gets). Container/local only (Wine is LGPL and ~265 MB; it is not in CI).
// Ends with === SUMMARY ===.
//   usage (repository root): [BROWSER=chromium|webkit] [MEM=3072] [WINE_TAR=/abs/wine.tar.gz] [WINE_H=MB|none]
//     [WINE_DEFAULT=0] [WINE_PUT=fetch|pieces|chunk] [WINE_UNTAR=tar] [PUT_WAY=chunk|b64] node x86jit/tests/wine-page.mjs
// X86-WINE-WEBKIT: WINE_ENV=X86_MEMLOG=1 logs each Wine process's memory size, end and refused maps ("x86mem" lines);
// during the run one "[ps]" line per change: x86 processes, K = "could not load kernel32" lines, H = hello-page lines,
// L = lines of Wine's log (the guest log is lost if the page dies)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { guestPut, servePiece } from './guest-put.mjs';
const pw = createRequire(import.meta.url)(process.env.PW || 'playwright');
const engine = process.env.BROWSER === 'webkit' ? pw.webkit : pw.chromium;
const root = process.cwd(),
  PORT = +(process.env.PORT || 8199),
  MEM = process.env.MEM || '3072',
  TAR = process.env.WINE_TAR || '',
  WINE_CMD = process.env.WINE_CMD || 'cmd /c echo hello-page',
  WINE_S = +(process.env.WINE_S || 900),
  HS = process.env.WINE_H || '256'; // area H, MB, for the second Wine run (X86_WINE_H)
const T = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
};
const srv = http
  .createServer((q, r) => {
    const u = decodeURIComponent(new URL(q.url, 'http://x').pathname);
    // the Wine sysroot tarball (the caller's file) at /__wine.tar.gz
    const p = u === '/__wine.tar.gz' && TAR ? TAR : path.join(root, u);
    if ((p !== TAR && !p.startsWith(root)) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
      r.writeHead(404);
      r.end();
      return;
    }
    r.writeHead(200, {
      'content-type': T[path.extname(p)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'same-origin',
    });
    (p === TAR ? servePiece(q, TAR) : fs.createReadStream(p)).pipe(r);
  })
  .listen(PORT);
const b = await engine.launch();
const p = await b.newPage();
let crashed = false;
p.on('crash', () => {
  crashed = true;
  console.log('[page crashed]');
});
p.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 160)));
const wineMem = []; // x86-worker.js, Wine mode: one line per x86 process at its end
p.on('console', (m) => {
  const s = m.text();
  if (s.startsWith('x86run wine-mode: ')) wineMem.push(s.slice(18));
  if (process.env.SYSLOG_FILE && /^x86 \d+ sys /.test(s)) fs.appendFileSync(process.env.SYSLOG_FILE, s + '\n');
  if (/x86|error/i.test(s) && !/^x86 \d+ sys /.test(s))
    console.log(`[console ${Math.round(Date.now() / 1000)}]`, s.slice(0, /^x86mem /.test(s) ? 4000 : 200));
});
await p.goto(`http://localhost:${PORT}/index.html?engine=unkernel&data=0&net=0&mem=${MEM}`);
await p.evaluate(() => (window.w ? 0 : document.getElementById('start')?.click())).catch(() => {});
// a page that died (WebKit past its memory budget) may never answer: 90 s without an answer counts as crashed
// X86-WINE-NEXT2: the timer is cleared when the page answers; before, every call's timer fired 90 s later anyway and
// marked the page crashed while it answered (the "page does not answer after Wine" of step 5 was this)
const text = () => {
  let t;
  return Promise.race([
    textOf().finally(() => clearTimeout(t)),
    new Promise((r) => {
      t = setTimeout(() => {
        if (!crashed) console.log('[page does not answer in 90 s: counted as crashed]');
        if (!crashed && process.env.HANG_STACK && process.env.BROWSER !== 'webkit') hangStack();
        crashed = true;
        r('');
      }, 90000);
    }),
  ]);
};
// HANG_STACK=1 (Chromium): where the page's main thread is when it stops answering (debugging aid)
const hangStack = async () => {
  const c = await p.context().newCDPSession(p);
  c.on('Debugger.paused', (e) => {
    for (const f of e.callFrames.slice(0, 12))
      console.log(`[hang] ${f.functionName || '?'} ${f.url.split('/').pop()}:${f.location.lineNumber + 1}`);
  });
  await c.send('Debugger.enable');
  await c.send('Debugger.pause');
};
const textOf = () =>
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
const t00 = Date.now();
for (; Date.now() - t00 < 300000; await sleep(1000))
  if (/Alpine Linux[\s\S]*(?:^|\n)[^\n]*[$#⇒](?: |$)/m.test(await text())) break;
await sleep(3000);
let k = 0;
const sh = async (cmd, ms = 300000) => {
  const id = 'm' + ++k;
  if (crashed) return null;
  await p.evaluate(() => term.clear());
  // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
  await p.evaluate((c) => send(c), `${cmd}; echo ${id}""-END\r`);
  for (const e = Date.now(); Date.now() - e < ms; await sleep(50)) {
    const s = await text();
    if (crashed) return null;
    if (s.includes(id + '-END')) return s;
  }
  console.log(
    `[no answer in ${ms} ms to: ${cmd.slice(0, 80)}] screen: ${(await text()).slice(-400).replace(/\n/g, ' / ')}`,
  );
  return null;
};
// browser RSS, MB: every process below this Node process (Playwright starts the browser as its child), minus Node
// itself, so other browsers on a shared host are not counted
const bpid = process.pid;
const rss = () => {
  const kids = new Map(),
    kb = new Map();
  for (const line of execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
    if (!m) continue;
    kb.set(+m[1], +m[3]);
    if (!kids.has(+m[2])) kids.set(+m[2], []);
    kids.get(+m[2]).push(+m[1]);
  }
  let sum = 0;
  for (const todo = bpid ? [bpid] : []; todo.length; ) {
    const q = todo.pop();
    if (q !== bpid) sum += kb.get(q) || 0;
    todo.push(...(kids.get(q) || []));
  }
  return Math.round(sum / 1024);
};
const rows = [],
  fails = [];
const check = (name, s, re, note = '') => {
  const ok = !!(s && re.test(s));
  rows.push(`| ${name} | ${ok ? 'OK' : 'FAIL'} | ${note} |`);
  if (!ok) fails.push(`${name}: ${(s || 'hang').slice(-300).replace(/\n/g, ' / ')}`);
  return ok;
};
const info = (name, v) => rows.push(`| ${name} | INFO | ${String(v).replace(/\|/g, '/')} |`);
// X86-SYSROOT-COPY: files go into the guest in pieces (guest-put.mjs; PUT_WAY=b64 for the old one-string copy)
const stamp = (s) => console.log(`[step ${Math.round(Date.now() / 1000)}] ${s}`);
const put = async (name, file) => {
  await guestPut(p, name, file, { way: process.env.PUT_WAY || 'chunk', guest: sh, ms: 120000 });
  await sh(`chmod +x ${name}`, 60000);
};
info('page booted', `${((Date.now() - t00) / 1000).toFixed(0)} s, ${rss()} MB`);
// ---------------------------------------------------------------- part 1
await put('/tmp/winepage-x86', 'x86jit/tests/bin/winepage-x86');
const off = await sh('cd /tmp && x86run /tmp/winepage-x86 10 2>&1; echo C=$?', 300000);
check('off: probe = x86jit, flat layout', off, /^probe: x86jit=1 wine=0/m);
check('off: maps (0x7ffe0000 is outside the flat window)', off, /maps: kuser FAIL/);
// off: an exec'd x86 ELF goes to the kernel's binfmt_misc (qemu-x86_64, absent with net=0: exit 126), never to x86jit
check(
  'off: exec of an x86 ELF goes to the kernel (binfmt), as before',
  off,
  /^(?![\s\S]*probe: x86jit=1[\s\S]*probe: x86jit=1)[\s\S]*fork \+ execve: exit \d+[\s\S]*vfork \+ execve: exit \d+/,
);
// X86-WINE-WEBKIT: the rows below use the 4 GB layout (X86_WINE_L/H=2047); with the page's default Wine layout (16 + 256
// MB) the probe, a static ELF at 0x400000 (not PIE), gets an area L down to its image, so its maps fit too (row "default")
const on = await sh(
  'cd /tmp && X86_MEM=wine X86_WINE_L=2047 X86_WINE_H=2047 x86run /tmp/winepage-x86 10 2>&1; echo C=$?',
  300000,
);
const cw = await sh('cd /tmp && X86_MEM=wine x86run /tmp/winepage-x86 10 2>&1; echo C=$?', 300000);
check(
  'wine default layout (H 256 MB, L down to a non-PIE image): maps, fork, exec stays on x86jit',
  cw,
  new RegExp(
    'maps: kuser ok, reserve ok, view ok, commit ok\\s*\\nfork: child sees the maps yes, parent keeps its own yes' +
      '\\s*\\nprobe: x86jit=1 wine=1\\s*\\nfork \\+ execve: exit 0',
  ),
);
check('wine: probe = x86jit, Wine layout', on, /^probe: x86jit=1 wine=1/m);
check('wine: KUSER 0x7ffe0000, 1 GB low reserve, view, commit', on, /maps: kuser ok, reserve ok, view ok, commit ok/);
check(
  'wine: fork copies the maps, parent keeps its own',
  on,
  /fork: child sees the maps yes, parent keeps its own yes/,
);
check(
  'wine: fork + execve of an x86 ELF stays on x86jit in Wine mode',
  on,
  /probe: x86jit=1 wine=1\s*\nfork \+ execve: exit 0/,
);
check('wine: posix_spawn of an x86 ELF, same', on, /probe: x86jit=1 wine=1\s*\nposix_spawn: err 0 exit 0/);
check('wine: vfork + execve of an x86 ELF, same', on, /probe: x86jit=1 wine=1\s*\nvfork \+ execve: exit 0/);
const fw = on && on.match(/forkwait: (\d+)\/(\d+), (\d+) us per fork/);
check('wine: 10 forks + exit + wait', on, /forkwait: 10\/10/, fw ? `${fw[3]} us per fork` : '');
const fo = off && off.match(/forkwait: (\d+)\/(\d+), (\d+) us per fork/);
info('off: 10 forks + exit + wait', fo ? `${fo[1]}/${fo[2]}, ${fo[3]} us per fork` : 'none');
console.log('--- off\n' + (off || 'hang').split(/C=\d+/)[0].slice(-900));
console.log('--- wine\n' + (on || 'hang').split(/C=\d+/)[0].slice(-900));
// ---------------------------------------------------------------- part 2: Wine
if (TAR && !crashed) {
  const R = '/tmp/wr';
  const t1 = Date.now();
  stamp('sysroot copy');
  // X86-SYSROOT-COPY: WINE_PUT=fetch (default: the least memory in WebKit of fetch, pieces and chunk) | pieces | chunk
  // (guest-put.mjs). What this copy and the unpack below cost: docs/briefs/X86-WEBKIT-GROWTH.md, "Sysroot copy"
  await guestPut(p, '/tmp/w.tgz', TAR, {
    way: process.env.WINE_PUT || 'fetch',
    url: '/__wine.tar.gz',
    guest: sh,
  });
  // WINE_UNTAR='/bin/busybox tar': unpack without the catalog's WebAssembly gzip (whose bytes pass through the page's
  // bridge: ~2 GB of late-collected page garbage in container WebKit, against ~50 MB; 3x slower). Default: the guest's tar
  const un = await sh(
    `mkdir -p ${R} && ` +
      `${process.env.WINE_UNTAR || 'tar'} -xzf /tmp/w.tgz -C ${R}; echo X=$?; rm -f /tmp/w.tgz; du -sm ${R} | cut -f1 | sed 's/^/MB=/'; free -m | sed -n 2p`,
    900000,
  );
  check(
    'Wine sysroot in the guest',
    un,
    /X=0/,
    `${((Date.now() - t1) / 1000).toFixed(0)} s, ${un?.match(/MB=(\d+)/)?.[1]} MB`,
  );
  // Wine checks that its prefix and server directories belong to getuid(); x86jit answers 1000 and the console is root,
  // so the run is made as uid 1000 (the files it makes are then its own, as on Linux)
  const wineRun = async (way, pre, mode) => {
    await sh(`rm -rf /tmp/pfx /tmp/.wine-${U} /tmp/w.end; mkdir -p /tmp/pfx && chown ${U} /tmp/pfx`, 60000);
    const env =
      `-u LD_PRELOAD ${mode} X86_ROOT=${R} WINEPREFIX=/tmp/pfx WINEDEBUG=${process.env.WINEDEBUG || 'err'} ` +
      `WINELOADERNOEXEC=1 ${process.env.SYSLOG_FILE ? 'X86_SYSLOG=1 ' : ''}HOME=/tmp PATH=${R}/usr/bin:/usr/local/bin:/usr/bin:/bin`;
    const run = `env ${env} timeout ${WINE_S} ${pre} ${R}/usr/bin/wine ${WINE_CMD}`;
    await sleep(3000);
    const base = rss();
    stamp(`wine run starts, RSS ${base} MB`);
    info(`${way}: browser RSS before, MB`, base);
    const t2 = Date.now();
    await p.evaluate(() => term.clear());
    const ps = "ps -o args | grep -c '^[^ ]*[i]nkwasi /tmp/wr\\|^[^ ]*[q]emu-x86_64\\|^/tmp/wr'";
    await p.evaluate(
      // biome-ignore lint/correctness/noUndeclaredVariables: send is the page terminal's input function (app/terminal.js)
      (c) => send(c),
      `cd /tmp; (su -s /bin/sh $(awk -F: '$3==${U}{print $1;exit}' /etc/passwd) -c '${run} < /dev/null > /tmp/w.log 2>&1; echo C=$? > /tmp/w.end') & ` +
        `while [ ! -e /tmp/w.end ]; do echo PS $(${ps}) K=$(grep -c 'load kernel32' /tmp/w.log) ` +
        `H=$(grep -c '^hello-page' /tmp/w.log) L=$(wc -l < /tmp/w.log); sleep 2; done; cat /tmp/w.end; ` +
        `tail -n ${process.env.WINE_TAIL || 25} /tmp/w.log; free -m | sed -n 2p; echo WINE""-END\r`,
    );
    let seenPs = '',
      peak = base,
      maxP = 0,
      out = '';
    for (; Date.now() - t2 < (WINE_S + 120) * 1000; await sleep(2000)) {
      peak = Math.max(peak, rss());
      out = await text();
      for (const m of out.matchAll(/PS (\d+)/g)) maxP = Math.max(maxP, +m[1]);
      const lastPs = [...out.matchAll(/PS \d+ K=\d+ H=\d+ L=\d+/g)].pop();
      if (lastPs && lastPs[0] !== seenPs) console.log(`[ps ${Math.round(Date.now() / 1000)}] ${(seenPs = lastPs[0])}`);
      if (out.includes('WINE-END')) break;
    }
    const secs = ((Date.now() - t2) / 1000).toFixed(0);
    const fr = out.match(/Mem:.*/)?.[0]?.replace(/\s+/g, ' ') || '?';
    // X86-WINE-NEXT2: a template string (in quotes, the shell got `${...}` and stopped: no answer, counted as a hang)
    const tA = Date.now(),
      log = await sh(
        `echo HELLO=$(grep -c "^hello-page" /tmp/w.log); tail -${process.env.WINE_TAIL || 25} /tmp/w.log; ls -la /tmp/pfx /tmp/.wine-* 2>&1 | head -20`,
        180000,
      );
    info(
      `${way}: page answers after Wine's end, s (lower = better)`,
      log ? ((Date.now() - tA) / 1000).toFixed(1) : 'no',
    );
    const ok = /HELLO=[1-9]/.test(log || '');
    rows.push(
      `| ${way}: \`wine ${WINE_CMD}\` | ${ok ? 'OK' : 'STOP'} | ${secs} s, ${out.match(/^C=\d+/m)?.[0] || 'no end'} |`,
    );
    if (!ok) {
      const stop = (log || '')
        .split('\n')
        .filter((l) => /^(wine|wineserver|sock_init|x86run)[:\w ]*:|err:/.test(l.trim()));
      info(`${way}: Wine's last lines`, stop.slice(-3).join(' // ') || 'none');
    }
    info(`${way}: browser RSS peak, MB (lower = better)`, `${peak} (+${peak - base})`);
    info(`${way}: most x86 processes at once (ps every 2 s)`, maxP);
    info(`${way}: guest free -m at the end`, fr);
    // the log as the terminal showed it when Wine ended (the page may stop answering later)
    console.log(`--- ${way} log\n` + (log || 'hang; at the end:\n' + out.slice(-4000)));
    await sh(`pkill -f 'inkwasi /tmp/wr'; pkill -f wineserver; pkill -f qemu-x86_64; sleep 2`, 120000);
  };
  const U = process.env.WINE_USER || '1000';
  info('accessible memory, part 1 processes (Wine mode)', wineMem.splice(0).join(' ; ') || 'none seen');
  // WINE_PE=MB: the first run with X86_WINE_PE (cpu/mem2.mjs: area H starts that much below 8 GB, for Wine's PE images)
  const pe = process.env.WINE_PE ? ` X86_WINE_PE=${process.env.WINE_PE}` : '';
  // WINE_ENV='A=1 B=2': more environment for every Wine run (e.g. X86_GC_NUDGE=50)
  const xe = process.env.WINE_ENV ? ` ${process.env.WINE_ENV}` : '';
  // WINE_DEFAULT=0: no run with the default area H (container WebKit: its memory budget, so only the WINE_H run)
  if (process.env.WINE_DEFAULT !== '0')
    await wineRun(`x86run, X86_MEM=wine${pe}${xe}`, 'x86run', `X86_MEM=wine${pe}${xe}`);
  info('Wine processes that ended (x86-worker.js)', wineMem.length);
  for (const l of wineMem.splice(0)) info('accessible memory', l);
  // WINE_H=none: only the run with the default area H
  if (HS !== 'none') {
    await wineRun(`x86run, X86_MEM=wine X86_WINE_H=${HS}${xe}`, 'x86run', `X86_MEM=wine X86_WINE_H=${HS}${xe}`);
    for (const l of wineMem.splice(0)) info('accessible memory', l);
  }
  // the page's default x86 path, for comparison: qemu-x86_64 in the guest (QEMU_BIN: Alpine's static aarch64 build;
  // kw-qemu's sysroot pointed at the Wine sysroot so the programs Wine execs find their libraries, as PROTON-P1 did)
  if (process.env.QEMU_BIN) {
    await put('/tmp/qemu-x86_64', process.env.QEMU_BIN);
    await sh(
      `cp /tmp/qemu-x86_64 /usr/bin/; rm -rf /usr/gnemul/qemu-x86_64; mkdir -p /usr/gnemul; ln -s ${R} /usr/gnemul/qemu-x86_64; touch ${R}/.kw-ready`,
      60000,
    );
    await wineRun('qemu-x86_64', `qemu-x86_64 -L ${R}`, '');
  }
  await sh(`pkill -f 'inkwasi /tmp/wr'; sleep 2; rm -rf ${R} /tmp/pfx /tmp/.wine-*`, 120000);
}
// ---------------------------------------------------------------- part 3: how many Wine-mode processes fit
// Wine-sized live processes (KUSER + 20 MB touched) started one at a time (each must say "hold: ready" before the
// next), until HOLD_N or until one fails or the page dies. Area H at HOLD_H MB (memory 2 GB + H) or at its default
// (HOLD_H=0: 2047 MB, memory 4 GB). Container WebKit counts each wasm memory's size against a per-page budget and
// kills the whole page past it, so this part runs last.
const HH = process.env.HOLD_H ?? HS,
  N = +(process.env.HOLD_N || 24);
if (N > 0 && !crashed) {
  const tag = HH === 'off' ? 'mode off (flat window)' : HH !== '0' ? `X86_WINE_H=${HH}` : 'H default (2047 MB)';
  await sh('pkill -f "inkwasi /tmp/wr"; rm -rf /tmp/wr; rm -f /tmp/h*.txt; echo ok', 60000);
  await sleep(4000);
  const before = rss();
  const modeEnv = HH === 'off' ? '' : `X86_MEM=wine ${HH !== '0' ? `X86_WINE_H=${HH} ` : ''}`;
  let ready = 0,
    fail = '';
  for (let i = 1; i <= N && !crashed; i++) {
    const o = await sh(
      `(${modeEnv}x86run /tmp/winepage-x86 hold 600 > /tmp/h${i}.txt 2>&1 &); ` +
        `n=0; while [ $n -lt 60 ] && ! grep -q . /tmp/h${i}.txt 2>/dev/null; do sleep 0.5; n=$((n+1)); done; echo GOT=$(cat /tmp/h${i}.txt)`,
      60000,
    );
    const got = [...(o || '').matchAll(/GOT=(.*)/g)].pop()?.[1] || '';
    if (/hold: ready/.test(got)) {
      ready = i;
      console.log(`hold ${i} ready, RSS ${rss()} MB, ${new Date().toISOString().slice(11, 19)}`);
    } else {
      fail = crashed ? 'the page crashed' : got.trim().slice(0, 160) || 'no answer in 30 s';
      break;
    }
  }
  const after = crashed ? null : rss();
  info(
    `${tag}: Wine-mode processes alive at once (KUSER + 20 MB each), started one by one`,
    `${ready} ready${fail ? `, #${ready + 1}: ${fail}` : ` (all ${N})`}; RSS ${before} -> ${after ?? '?'} MB`,
  );
  if (!crashed) await sh('pkill -f "winepage-x86 hold"; sleep 3; echo done', 60000);
}
console.log(
  `\n=== SUMMARY ===\n${engine.name()} ${b.version()}: X86-WINE-PAGE step 4\n| check | result | note |\n|---|---|---|`,
);
console.log(rows.join('\n'));
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
await b.close();
srv.close();
process.exit(fails.length ? 1 : 0);
