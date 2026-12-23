// OFFLINE-GREP: a program whose module cannot be fetched now (no network, the mirror does not answer) and that BusyBox has too:
// its Linux process, which has read nothing yet, becomes /usr/local/sbin/inksoc-fast (inksoc-uk-setup) told to use BusyBox.
// So the output and the exit code are BusyBox's. The next run asks for the module again.

// the names that inksoc-uk-setup and inksoc-tool-links send to inksoc-fast, without those BusyBox does not have (diff3, sdiff...)
const NAMES = new Set(
  'find gzip gunzip zcat grep egrep fgrep sort md5sum sha1sum sha256sum sha512sum awk diff cmp'.split(' '),
);
export const inBusybox = (name) => NAMES.has(name);

const OPENAT = 257,
  READ = 0,
  EXECVE = 59,
  CLOEXEC = 0x80000;
const cstr = (s) => new TextEncoder().encode(s + '\0');

/** How many arguments the process has, the program's name included. From /proc: in HELLO an empty argument looks like the list's end. */
async function countArgs(prog) {
  const path = cstr('/proc/self/cmdline'),
    chunk = 65536;
  const { r: fd } = await prog.request(prog.pid, OPENAT, [-100, prog.base, CLOEXEC, 0], path, 0);
  if (!(fd >= 0)) return -1;
  for (let nuls = 0; ; ) {
    const { r, out } = await prog.request(prog.pid, READ, [fd, prog.base, chunk], null, chunk);
    if (!(r >= 0)) return -1;
    if (r === 0) return nuls - 2; // before them: the stub and its file (binfmt_misc, flag P)
    for (let i = 0; i < r; i++) if (out[i] === 0) nuls++;
  }
}

/** The NUL-ended strings of `bytes`, as they are (a file name need not be UTF-8). */
function strings(bytes) {
  const list = [];
  for (let at = 0; at < bytes.length; ) {
    const end = bytes.indexOf(0, at) + 1 || bytes.length;
    list.push(bytes.subarray(at, end));
    at = end;
  }
  return list;
}

/** execve(path, argv, env) in the buffer of the process: two lists of pointers, then the strings. */
function execArgs(base, argv, env) {
  const envAt = (argv.length + 1) * 8,
    textAt = envAt + (env.length + 1) * 8,
    all = [...argv, ...env];
  const data = new Uint8Array(all.reduce((n, s) => n + s.length, textAt)),
    view = new DataView(data.buffer);
  let at = textAt;
  all.forEach((s, i) => {
    view.setBigUint64(8 * (i < argv.length ? i : i + 1), BigInt(base + at), true);
    data.set(s, at);
    at += s.length;
  });
  return { data, args: [base + textAt, base, base + envAt] };
}

/** Makes the process of `prog` BusyBox's program of the same name; false: it stays as it was. */
export async function runBusybox(prog, { info, size }) {
  const name = prog.name();
  if (!inBusybox(name)) return false;
  const argc = await countArgs(prog);
  if (argc < 1) return false;
  const all = strings(info), // the file, argc arguments, an empty one, the environment
    mine = /^(INKSOC_BUSYBOX|INKFAST_NAME)=/;
  const argv = [cstr('/usr/local/sbin/inksoc-fast'), ...all.slice(2, 1 + argc)],
    env = all.slice(2 + argc).filter((s) => !mine.test(new TextDecoder().decode(s.subarray(0, 16))));
  const { data, args } = execArgs(prog.base, argv, [cstr('INKSOC_BUSYBOX=1'), cstr('INKFAST_NAME=' + name), ...env]);
  if (data.length > size) return false;
  const { r } = await prog.request(prog.pid, EXECVE, args, data, 0);
  return r === undefined; // an answer = it did not work; none = the connection closed, BusyBox runs
}
