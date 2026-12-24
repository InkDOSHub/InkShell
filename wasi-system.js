// What: WASI calls that are not about files: arguments, clock, random numbers, waiting, the end.
// Never: open or read files by path.
// The WASI calls of a WebAssembly program (wasi.js) that are not about files: arguments, environment, clock, random numbers,
// waiting (poll_oneoff), the terminal, the end.
import { Exit, NR, cstr, dv, encoder, flushWrites, linuxFd, sys, u8 } from './wasi-linux.js?v=6';
import { ashellSystem } from './wasi-spawn.js?v=7';

// ---- Arguments, environment ----

function putStrings(run, list, ptrs, buf) {
  const d = dv(run);
  let o = buf;
  list.forEach((s, i) => {
    const b = cstr(s);
    d.setUint32(ptrs + 4 * i, o, true);
    u8(run).set(b, o);
    o += b.length;
  });
  return 0;
}
function putSizes(run, list, a, b) {
  dv(run).setUint32(a, list.length, true);
  dv(run).setUint32(
    b,
    list.reduce((t, s) => t + encoder.encode(s).length + 1, 0),
    true,
  );
  return 0;
}
function environGet(run, a, b) {
  // the "PWD=..." string, in the program's memory now, becomes its cwd
  putStrings(run, run.envs, a, b);
  run.folderGiven = !!run.slot; // from now on "/" there means that the program went to "/"
  if (run.slot && dv(run).getUint32(run.slot.ptr, true) === run.slot.lit)
    dv(run).setUint32(run.slot.ptr, b + run.slot.at, true);
  return 0;
}
/** The program does not ask for its environment (a small C program: item 77): the shell's folder goes in a page of its own. */
export function setFolderInMemory(run) {
  try {
    const c = cstr(run.slot.cwd),
      at = run.mem.grow(1) * 65536;
    u8(run).set(c, at);
    if (dv(run).getUint32(run.slot.ptr, true) === run.slot.lit) dv(run).setUint32(run.slot.ptr, at, true);
  } catch {}
}

// ---- Clock, random ----

function clockResGet(run, id, p) {
  dv(run).setBigUint64(p, 1000n, true);
  return 0;
}
function clockTimeGet(run, id, prec, p) {
  dv(run).setBigUint64(p, id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.round(performance.now() * 1e6)), true);
  return 0;
}
function randomGet(run, p, n) {
  const b = new Uint8Array(n);
  for (let o = 0; o < n; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536)));
  u8(run).set(b, p);
  return 0;
}

// ---- poll_oneoff ----

// A subscription (48 bytes): the program's own number at 0, its kind at 8 (0 clock, 1 read, 2 write), what it waits for from 16 on.
// An event (32 bytes): the number at 0, an error at 8, the kind at 10.
const subscription = (inp, i) => inp + 48 * i;
function putEvent(d, s, o) {
  d.setBigUint64(o, d.getBigUint64(s, true), true);
  d.setUint16(o + 8, 0, true);
  d.setUint8(o + 10, d.getUint8(s + 8));
}
/** ns until the clock subscription at `s`. */
function clockWait(d, s) {
  const t = Number(d.getBigUint64(s + 24, true));
  return d.getUint16(s + 40, true) & 1 ? Math.max(0, t - Date.now() * 1e6) : t;
}

/** Vim waiting for a key: Linux poll() on the descriptors, with the clock subscription (`wait` ns, -1: none) as timeout.
 *  The numbers of the subscriptions that are ready; null: poll failed. */
function pollDescriptors(run, subs, wait) {
  const pf = new Uint8Array(8 * subs.length),
    pv = new DataView(pf.buffer);
  subs.forEach((f, k) => {
    pv.setInt32(8 * k, f.lfd, true);
    pv.setInt16(8 * k + 4, f.tag === 1 ? 1 : 4, true);
  });
  const ms = wait < 0 ? 0x7fffffff : Math.min(0x7fffffff, Math.ceil(wait / 1e6));
  const { r, out } = sys(run, NR.poll, [run.base, subs.length, ms], pf, pf.length);
  if (r < 0 || !out) return null;
  const ov = new DataView(out.buffer, out.byteOffset, out.byteLength);
  return subs.filter((_, k) => ov.getInt16(8 * k + 6, true)).map((f) => f.i);
}
function sleep(run, ns) {
  const ts = new Uint8Array(16),
    tv = new DataView(ts.buffer);
  tv.setBigUint64(0, BigInt(Math.floor(ns / 1e9)), true);
  tv.setBigUint64(8, BigInt(ns % 1e9), true);
  sys(run, NR.nanosleep, [run.base, 0], ts);
}

function pollOneoff(run, inp, outp, n, np) {
  const d = dv(run),
    subs = []; // the ones on a descriptor
  let wait = -1,
    clock = -1; // number of the first clock subscription
  for (let i = 0; i < n; i++) {
    const s = subscription(inp, i),
      tag = d.getUint8(s + 8);
    putEvent(d, s, outp + 32 * i);
    if (tag === 0) {
      const t = clockWait(d, s);
      wait = wait < 0 ? t : Math.min(wait, t);
      if (clock < 0) clock = i;
    } else {
      const lfd = linuxFd(run, d.getUint32(s + 16, true));
      if (lfd != null) subs.push({ i, tag, lfd });
    }
  }
  const ready = subs.length ? pollDescriptors(run, subs, wait) : null;
  if (ready) {
    if (!ready.length && clock >= 0) ready.push(clock);
    ready.forEach((i, m) => {
      const o = outp + 32 * m;
      putEvent(d, subscription(inp, i), o);
      d.setBigUint64(o + 16, 0n, true);
      d.setUint16(o + 24, 0, true);
    });
    d.setUint32(np, ready.length, true);
    return 0;
  }
  if (wait > 0) sleep(run, wait);
  d.setUint32(np, n, true);
  return 0;
}

// ---- The end ----

// the process ends: exit_group in the stub (its parent gets `code`)
export function exit(run, code) {
  run.prof && run.prof('exit');
  try {
    flushWrites(run);
    if (run.werr === -32) run.werr = 0;
    if (run.werr) {
      run.werr = 0;
      if (!code) code = 1;
      const m = encoder.encode(`${run.args[0] || 'wasm'}: write error\n`);
      sys(run, NR.write, [2, run.base, m.length], m);
    }
  } catch {}
  try {
    sys(run, NR.exitGroup, [code]);
  } catch {}
  throw new Exit(code);
}
/** Writes a line of this host on the program's error output. */
export function complain(run, text) {
  const m = encoder.encode(text);
  sys(run, NR.write, [2, run.base, m.length], m);
}

/** The WASI calls of this file, for the program `run`. */
export const systemCalls = (run) => ({
  args_get: (a, b) => putStrings(run, run.args, a, b),
  args_sizes_get: (a, b) => putSizes(run, run.args, a, b),
  environ_get: (a, b) => environGet(run, a, b),
  environ_sizes_get: (a, b) => putSizes(run, run.envs, a, b),
  clock_res_get: (id, p) => clockResGet(run, id, p),
  clock_time_get: (id, prec, p) => clockTimeGet(run, id, prec, p),
  random_get: (p, n) => randomGet(run, p, n),
  poll_oneoff: (inp, outp, n, np) => pollOneoff(run, inp, outp, n, np),
  sched_yield: () => 0,
  proc_exit: (code) => exit(run, code),
  proc_raise: () => 52,
  sock_accept: () => 52,
  sock_recv: () => 52,
  sock_send: () => 52,
  sock_shutdown: () => 52,
  // a-Shell's wasi-libc (holzschu/wasi-libc, programs of github.com/holzschu/a-Shell-commands) replaces getcwd/chdir/fchdir/system
  // with imports in the wasi_snapshot_preview1 module itself (item AS1; shared by the catalog's a-Shell programs):
  //   ashell_getcwd(buf, len, &used): the shell's folder; ashell_chdir(path, len): checked, then only what getcwd answers
  //   (relative paths of fd calls still follow the folder the program started in); ashell_fchdir: not supported (wasi-paths.js);
  //   ashell_system(cmd, len): /bin/sh -c cmd through the host channel (wasi-spawn.js)
  ashell_system: (p, n) => ashellSystem(run, p, n),
});

/** Terminal control for full-screen programs (less): WASI has no ioctl. TCGETS / TCSETS (36 bytes, the kernel's struct termios)
 *  and TIOCGWINSZ; 0 = ok. */
export function terminalCalls(run) {
  const get = (fd, request, p, length) => {
    const lfd = linuxFd(run, fd);
    if (lfd == null) return 1;
    const { r, out } = sys(run, NR.ioctl, [lfd, request, run.base], null, length);
    if (r < 0 || !out) return 1;
    u8(run).set(out.subarray(0, length), p);
    return 0;
  };
  return {
    tty_get: (fd, p) => get(fd, 0x5401, p, 36),
    tty_size: (fd, p) => get(fd, 0x5413, p, 8),
    tty_set: (fd, p) => {
      const lfd = linuxFd(run, fd);
      if (lfd == null) return 1;
      return sys(run, NR.ioctl, [lfd, 0x5402, run.base], u8(run).slice(p, p + 36)).r < 0 ? 1 : 0;
    },
  };
}
