// What: measures the device and the engine, and chooses the engine's fast calls.
// Never: turn on the fast calls before this browser has shown that they work.
/* What the page knows about the device and the engine: the garbage probe (?ukgc=), the choice of the engine's tail calls and its
   proof (?jittail=), the device's memory pressure told to the guest, time per realbench step (?wasiprof=2), and the files of
   bench/gfxtest. */
import { install as gcProbe } from './gcprobe.js?v=16';
import { WEBKIT_UA, IOS_DEV, mirrorFetch, vulkanWindow } from './uk-env.js?v=5';

// JIT-COST B2: ?jittail=N must prove itself. Runs in the page and, as text, in each engine Worker: whether this browser takes
// WebAssembly tail calls at all, and how many of the first 2,000 modules the engine's JIT really compiled hold one
// (return_call_indirect, type 0, table 0, end: jitcore.zig's only chain exit). `say` gets { can, mods, tail }.
function tailProof(say) {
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

// items H1/H2: count Wisp bytes in the kernel Worker and run a short allocation burst there every 16 MB received, so WebKit
// collects the network garbage early (H1 [CI-WebKit]: 60 MB wget peak 1295/1162 -> 834/911 MB). Default on in WebKit
// (iOS/iPadOS/Safari); ?ukgc=off|worker|page|both wins (page = H1 comparison; both = H3 test: worker + page busy timer)
export function startGcProbe(host) {
  const m = host.query.get('ukgc') || (WEBKIT_UA ? 'worker' : 'off');
  if (m === 'worker' || m === 'page' || m === 'both')
    gcProbe(
      m,
      (host.info.gc = {}),
      Math.max(1, Math.min(64, parseInt(host.query.get('ukgcmb'), 10) || 2)) << 20,
      host.query.get('ukrot') === '0' ? 2 ** 52 : undefined,
    ); // ?ukrot=0 (debug) = no byte rotation
}

function watchTailCalls(host) {
  let proof = '';
  // the engine's modules are counted, for the terminal (tailLine) and window.__uk.jitTailProof
  const ch = 'ink-tail-' + Math.random().toString(36).slice(2),
    see = (from) => (s) => {
      if (s.mods || !host.info.jitTailProof) host.info.jitTailProof = { from, can: s.can, mods: s.mods, tail: s.tail };
    };
  try {
    tailProof(see('page'));
    new BroadcastChannel(ch).onmessage = (e) => see('worker')(e.data);
    proof = `try{const c=new BroadcastChannel('${ch}');(${tailProof})((s)=>c.postMessage(s))}catch(e){}`;
  } catch (e) {
    host.info.jitTailProof = { err: String((e && e.message) || e) };
  }
  return proof;
}

// item IPAD-JIT (owner 13/12, iPad Safari and XeOS, iPadOS 27.2.1: the tab crashed ~2 s into every start, right after the
// kernel compiled; the iPhone on the same version and settings booted). The SDK turns its JIT's WebAssembly tail calls off on
// mobile WebKit, which it tells by "Mobile/" in the user agent (web.mjs: /AppleWebKit/ && /Mobile\// -> no tail calls, or
// KW_JIT_TAIL=0). iPad Safari sends the desktop (Mac) user agent, without "Mobile/", so it got the tail calls. Here every
// iPhone/iPad (also the Mac-looking iPad: MacIntel + touch) sets KW_JIT_TAIL=0 in the page and in each engine Worker.
// ?jittail=1 leaves the SDK's own choice (to show the crash), ?jittail=0 forces it off anywhere.
// item JITTAIL-IOS: on an iPhone/iPad app.js (`tails`) may decide otherwise: { on, why, note }; null = its rules do not apply.
export function chooseTailCalls(host) {
  const iosDev = IOS_DEV;
  const jt = host.query.get('jittail');
  // ?jittail=2 forces them on anywhere (JIT-COST B2: the tail-call A/B on the owner's iPhone)
  const tv = jt === '2' || (host.tails && host.tails.on) ? '1' : jt === '0' || (jt !== '1' && iosDev) ? '0' : null;
  if (tv) {
    globalThis.KW_JIT_TAIL = tv;
    host.info.jitTail = host.tails
      ? (host.tails.on ? 'on: ' : 'off: ') + host.tails.why
      : tv === '1'
        ? 'on (?jittail=2)'
        : 'off';
    const proof = jt ? watchTailCalls(host) : ''; // only when asked
    const B1 = window.Blob;
    window.Blob = class extends B1 {
      constructor(parts, opts) {
        if (
          Array.isArray(parts) &&
          parts.length === 1 &&
          typeof parts[0] === 'string' &&
          parts[0].startsWith('/*unkernel-worker:')
        ) {
          const i = parts[0].indexOf('*/') + 2;
          parts = [parts[0].slice(0, i) + `self.KW_JIT_TAIL='${tv}';` + proof + parts[0].slice(i)];
          host.info.jitTailWorkers = (host.info.jitTailWorkers || 0) + 1;
        }
        super(parts, opts);
      }
    };
  } else host.info.jitTail = jt === '1' ? 'SDK choice (?jittail=1)' : 'SDK choice';
}

// the terminal's line about the engine's tail calls: cat /run/inksoc/jittail (written with ?jittail= only)
const tailLine = (host) => {
  const p = host.info.jitTailProof || {},
    n = p.mods || 0;
  return (
    'wasm tail calls: ' +
    (n < 20 ? 'not known yet' + (p.err ? ' (' + p.err + ')' : '') : p.tail ? 'ON' : 'OFF') +
    ' (asked ?jittail=' +
    host.query.get('jittail') +
    '; this browser ' +
    (p.can ? 'has' : 'does NOT have') +
    ' them; ' +
    (p.tail || 0) +
    ' of the first ' +
    n +
    ' compiled modules use them; engine in the ' +
    (p.from || '?') +
    ')' +
    (host.tails ? '; the page chose ' + host.info.jitTail : '')
  );
};

// bench/gfxtest: the owner's test of ?vkwin and ?jittail, into /run (RAM, nothing on the disk): `sh /run/gfxtest`
export const putGfxtest = async (host, me) => {
  const get = (f) =>
    mirrorFetch(new URL('bench/gfxtest/' + f + '?v=2', location.href))
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(f + ' ' + r.status))))
      .then((b) => new Uint8Array(b));
  const put = async (cmd, input) => {
    const r = await me.exec('/bin/busybox', ['sh', '-c', 'B=/bin/busybox; $B mkdir -p /run/inksoc; ' + cmd], {
      user: 'root',
      timeout: 60000,
      input,
    });
    if (r.exitCode) throw new Error((r.stderr || 'exit ' + r.exitCode).trim().slice(0, 200));
  };
  const enc = (s) => new TextEncoder().encode(s),
    tail = async () => {
      if (host.query.get('jittail')) await put('$B cat > /run/inksoc/jittail', enc(tailLine(host) + '\n'));
    };
  const [sh, bin] = await Promise.all([get('gfxtest.sh'), get('gfxload.gz')]);
  await put('$B gunzip -c > /run/inksoc/gfxload && $B chmod 755 /run/inksoc/gfxload', bin);
  // why a Vulkan program cannot run here, in words (empty = it can): the driver itself only answers "-9"
  const gpu = !navigator.gpu
    ? 'no WebGPU in this browser: Vulkan programs need it (Safari 26 or newer)'
    : await Promise.race([
        navigator.gpu.requestAdapter().then(
          (a) => (a ? '' : 'WebGPU is there but gives no graphics adapter'),
          (e) => 'WebGPU failed: ' + ((e && e.message) || e),
        ),
        new Promise((r) => setTimeout(() => r('WebGPU did not answer in 5 s'), 5000)),
      ]);
  await put('$B cat > /run/inksoc/gfxgpu', enc(gpu ? gpu.replace(/\s+/g, ' ').slice(0, 160) + '\n' : ''));
  await put(
    '$B cat > /run/inksoc/gfxpage',
    enc(
      'build ' +
        host.build +
        ', ?vkwin=' +
        (vulkanWindow(host.query) || 'no') +
        ', ?jittail=' +
        (host.query.get('jittail') || 'no') +
        ', engine in the ' +
        (host.info.bootUk && host.info.bootUk.worker ? 'worker' : 'page') +
        '\n' +
        navigator.userAgent.slice(0, 160) +
        '\n',
    ),
  );
  await tail();
  await put('$B cat > /run/gfxtest && $B chmod 755 /run/gfxtest', sh);
  for (const s of [5, 15, 45, 75])
    setTimeout(() => {
      if (host.vm === me) tail().catch(() => {});
    }, s * 1000);
};

// item XEOS-MEM2: XeOS 2.8.27 shares navigator.deviceMemory and a PressureObserver('memory') (opt-in per site); the page sends
// {type:'mem', dev, level, relief}. The guest gets /run/inksoc-hostmem (inkcheck prints it); on 'serious'/'critical' (relief, at
// most once per 30 s) inkwasi lets go of its spare Workers. Not the Linux page cache: WebAssembly memory never
// shrinks (nothing goes back to the device), and a drop_caches here left the next WebAssembly programs stuck (test xeos-mem2).
// one memory message at a time: two root commands at once (critical, then serious 1 s later) left the guest shell stuck
export function hostMemory(host, m) {
  host.memQ = host.memQ.then(() => tellGuestMemory(host, m)).catch(() => {});
}
async function tellGuestMemory(host, m) {
  if (!host.vm || !host.setupDone) {
    host.memLater = m;
    return;
  }
  (host.info.memLog = host.info.memLog || []).push([
    m.level,
    m.relief ? 1 : 0,
    Math.round(performance.now() - host.memAt),
  ]);
  const lvl = ['nominal', 'fair', 'serious', 'critical'].includes(m.level) ? m.level : 'unknown',
    dev = +m.dev > 0 ? m.dev + ' GB' : '?';
  let extra = '';
  if (m.relief && (lvl === 'serious' || lvl === 'critical') && performance.now() - host.memAt > 30000) {
    host.memAt = performance.now();
    const t = host.wasi && host.wasi.trim ? host.wasi.trim() : { workers: 0 };
    host.info.memRelief = (host.info.memRelief || 0) + 1;
    host.info.memTrim = t;
    extra = ` relief=${host.info.memRelief} (spare workers ${t.workers})`;
  }
  await host
    .root('printf "device=%s pressure=%s%s\n" "$0" "$1" "$2" > /run/inksoc-hostmem', [dev, lvl, extra])
    .catch(() => {});
}
