/* Measurements, only with a switch in the address: time per realbench step (?wasiprof=2), proof of the engine's tail calls
   (?jittail=) and the graphics test of bench/gfxtest. */

// JIT-COST B2: ?jittail=N must prove itself. Runs in the page and, as text, in each engine Worker: whether this browser takes
// WebAssembly tail calls at all, and how many of the first 2,000 modules the engine's JIT really compiled hold one
// (return_call_indirect, type 0, table 0, end: jitcore.zig's only chain exit). `say` gets { can, mods, tail }.
export function tailProof(say) {
  const W = WebAssembly,
    M = W.Module,
    st = {
      can: W.validate(
        new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 6, 1, 4, 0, 18, 0, 11]),
      ),
      mods: 0,
      tail: 0,
    };
  function Module(b, ...rest) {
    const m = new M(b, ...rest),
      u = b instanceof Uint8Array ? b : null;
    if (u && u.length < 65536) {
      st.mods++;
      for (let i = u.indexOf(0x13); i >= 0; i = u.indexOf(0x13, i + 1))
        if (u[i + 1] === 0 && u[i + 2] === 0 && u[i + 3] === 11) {
          st.tail++;
          break;
        }
      if (st.mods === 2000 && W.Module === Module) W.Module = M;
      if (st.mods % (st.mods < 100 ? 10 : 100) === 0) say(st);
    }
    return m;
  }
  Module.prototype = M.prototype;
  Object.setPrototypeOf(Module, M);
  W.Module = Module;
  say(st);
}
/* item STEPPROF (?wasiprof=2, measurement only): where the time of each realbench step goes. inkwasi.js logs every
   WebAssembly program (connection, first call, exit, end, bridge calls and their wait, module fetch + compile); this
   watches the terminal for realbench's lines (header, download, one line per step) and, at its REALBENCH line, prints
   per step: wall time; "no-program" = wall minus the time any WebAssembly program other than a shell was alive (BusyBox
   emulated in the kernel, the shell itself, fork/exec, pipes); the WebAssembly shells started in the step (dash for
   $(...)) and their own compute; and summed over the other programs: start (connection to first call, compile
   included), compile, calls to Linux and the time waiting on them, compute (run minus calls), end. Programs of a pipeline overlap, so
   the sums can exceed the wall time. All times are page time (performance.now), ms. */
export function makeStepProf(print) {
  const NR = {
    0: 'read',
    1: 'write',
    3: 'close',
    7: 'poll',
    17: 'pread64',
    18: 'pwrite64',
    42: 'connect',
    44: 'sendto',
    45: 'recvfrom',
    4: 'stat',
    5: 'fstat',
    8: 'lseek',
    16: 'ioctl',
    22: 'pipe',
    32: 'dup',
    33: 'dup2',
    59: 'execve',
    61: 'wait4',
    72: 'fcntl',
    79: 'getcwd',
    217: 'getdents64',
    257: 'openat',
    262: 'newfstatat',
    263: 'unlinkat',
    293: 'pipe2',
    1000: 'statbatch',
    1001: 'spawn',
    1002: 'prefetch',
    1003: 'openread',
  };
  const log = [],
    SH = /^-?(sh|dash|bash|ash)$/,
    dec = new TextDecoder(),
    STEP = /^(download|extract|explore|edit|git|build|logs|python|sqlite|backup|script)\s+(\S+)/;
  let part = '',
    marks = null;
  const r = (x) => Math.round(x);
  const report = () => {
    const rows = [
      '=== STEPPROF v2 (ms; page clock' +
        (new URLSearchParams(location.search).get('wasimods')
          ? ', wasimods=' + new URLSearchParams(location.search).get('wasimods')
          : '') +
        ') ===',
      'step wall no-program | shells: n alive-outside-calls (includes waiting for children) | programs: n start compile calls:wait compute end [most run]',
    ];
    let T = null;
    const calls = ['calls by kind: name count/ms(ms of the calls over 1 ms)'],
      TK = {};
    for (let i = 1; i < marks.length; i++) {
      const a = marks[i - 1].t,
        b = marks[i].t,
        all = log.filter((x) => x.t0 >= a && x.t0 < b),
        ps = all.filter((x) => !SH.test(x.name)),
        shs = all.filter((x) => SH.test(x.name));
      // union of program lifetimes inside [a, b]
      const iv = ps
        .map((x) => [Math.max(a, x.t0), Math.min(b, x.end)])
        .filter((v) => v[1] > v[0])
        .sort((x, y) => x[0] - y[0]);
      let alive = 0,
        cs = -1,
        ce = -1;
      for (const [s0, e0] of iv) {
        if (s0 > ce) {
          if (ce > cs) alive += ce - cs;
          cs = s0;
          ce = e0;
        } else ce = Math.max(ce, e0);
      }
      if (ce > cs) alive += ce - cs;
      const sum = (f) => ps.reduce((t, x) => t + f(x), 0);
      const v = {
        wall: b - a,
        lin: b - a - alive,
        shn: shs.length,
        shc: shs.reduce((t, x) => t + Math.max(0, x.exit - x.first - x.cms), 0),
        n: ps.length,
        start: sum((x) => x.first - x.t0),
        comp: sum((x) => x.comp),
        cn: sum((x) => x.cn),
        wait: sum((x) => x.cms),
        comp2: sum((x) => Math.max(0, x.exit - x.first - x.cms)),
        end: sum((x) => x.end - x.exit),
      };
      if (marks[i].name !== 'download') {
        T = T || { wall: 0, lin: 0, shn: 0, shc: 0, n: 0, start: 0, comp: 0, cn: 0, wait: 0, comp2: 0, end: 0 };
        for (const k in T) T[k] += v[k];
      }
      // STEPPROF-SPLIT: the step's calls by kind (all its programs, shells too): name count/ms, and the ms of the calls over 1 ms
      // (a read of a pipe waits there for the program writing it: that wait is the other program's work, not bridge cost)
      const byNr = {};
      for (const x of all)
        for (const k in x.nr || {}) {
          const o = byNr[k] || (byNr[k] = [0, 0, 0]),
            y = x.nr[k];
          o[0] += y[0];
          o[1] += y[1];
          o[2] += y[2];
        }
      const kinds = Object.entries(byNr)
        .sort((x, y) => y[1][1] - x[1][1])
        .slice(0, 5)
        .map(([k, o]) => `${NR[k] || k} ${o[0]}/${r(o[1])}(${r(o[2])})`)
        .join(', ');
      for (const k in byNr) {
        const o = TK[k] || (TK[k] = [0, 0, 0]);
        o[0] += byNr[k][0];
        o[1] += byNr[k][1];
        o[2] += byNr[k][2];
      }
      calls.push(`  ${marks[i].name} calls: ${kinds}`);
      const top = Object.entries(all.reduce((m, x) => ((m[x.name] = (m[x.name] || 0) + 1), m), {}))
        .sort((x, y) => y[1] - x[1])
        .slice(0, 4)
        .map(([k, n]) => k + 'x' + n)
        .join(' ');
      rows.push(
        `${marks[i].name} ${r(v.wall)} ${r(v.lin)} | ${v.shn} ${r(v.shc)} | ${v.n} ${r(v.start)} ${r(v.comp)} ` +
          `${v.cn}:${r(v.wait)} ${r(v.comp2)} ${r(v.end)}${top ? ' [' + top + ']' : ''}`,
      );
    }
    if (T)
      rows.push(
        `total-of-steps ${r(T.wall)} ${r(T.lin)} | ${T.shn} ${r(T.shc)} | ${T.n} ${r(T.start)} ${r(T.comp)} ${T.cn}:${r(T.wait)} ${r(T.comp2)} ${r(T.end)}`,
      );
    calls.push(
      '  all steps: ' +
        Object.entries(TK)
          .sort((x, y) => y[1][1] - x[1][1])
          .slice(0, 8)
          .map(([k, o]) => `${NR[k] || k} ${o[0]}/${r(o[1])}(${r(o[2])})`)
          .join(', '),
    );
    rows.push(...calls, '=== END ===');
    for (const x of rows) print(x);
  };
  const line = (l) => {
    l = l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
    const t = performance.now();
    if (/^realbench v\d/.test(l)) {
      marks = [{ name: 'header', t }];
      return;
    }
    if (!marks) return;
    const m = STEP.exec(l);
    if (m) marks.push({ name: m[1], t });
    else if (/^REALBENCH v\d/.test(l)) {
      const mk = marks;
      marks = null;
      if (mk.length > 1) {
        marks = mk;
        report();
        marks = null;
      }
    }
  };
  return {
    log,
    out(b) {
      part += dec.decode(b, { stream: true });
      let i;
      while ((i = part.indexOf('\n')) >= 0) {
        line(part.slice(0, i));
        part = part.slice(i + 1);
      }
      if (part.length > 4096) part = part.slice(-4096);
    },
  };
}
