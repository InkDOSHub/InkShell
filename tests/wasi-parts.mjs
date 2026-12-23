// TIDY: the parts of wasi.js that no other test names, so that it can be split without losing one of them:
// sockets (/dev/tcp), mv between two disks, the a-Shell calls, the terminal size, and the requests a program writes to
// /dev/inksoc (pid, kill, seekfd, spawn).
//
// The program is a JavaScript function that calls the same imports as a WebAssembly program does. Linux is a small fake
// (class Linux) with two disks, sockets and processes. The checks look at what the program and Linux end up with, not at
// the order of the calls, so moving code does not turn them red.
// node tests/wasi-parts.mjs   (no packages, no browser, takes about a second)
import { runModule } from '../wasi.js';

const BASE = 65536; // where the call buffer lies in the fake process
const SIZE = 8192; // small on purpose: long data needs several calls
const DIR = 0o040755;
const REGULAR = 0o100000;
const TERMINAL = 0o020620;
const ENOSYS = -38;
const WNOHANG = 1;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const zeroEnd = (data, from) => data.indexOf(0, from);
const text = (data, address) => decoder.decode(data.subarray(address - BASE, zeroEnd(data, address - BASE)));

/** The Linux calls these parts use, with the results the real kernel gives. Paths under /tmp are on a second disk. */
class Linux {
  constructor({ cwd = '/', fastSpawn = true, diskRoom = Infinity } = {}) {
    Object.assign(this, { cwd, fastSpawn, diskRoom });
    this.files = new Map(); // path -> { mode, bytes }
    for (const path of ['/', '/tmp', '/root', '/root/work', '/bin']) this.files.set(path, { mode: DIR });
    this.addFile('/bin/sh', 'a shell', 0o755);
    this.open = new Map(); // descriptor -> what it stands for
    for (const fd of [0, 1, 2]) this.open.set(fd, { file: { mode: TERMINAL }, at: 0 });
    this.termios = Uint8Array.from({ length: 36 }, (_, i) => i + 1);
    this.server = null; // (request text) -> reply text, or null to say nothing
    this.connections = [];
    this.children = [];
    this.signals = [];
    this.interruptedWaits = 0;
    this.output = '';
    this.exitCode = null;
  }

  addFile(path, content, mode = 0o644) {
    this.files.set(path, {
      mode: REGULAR | mode,
      bytes: typeof content === 'string' ? encoder.encode(content) : content,
    });
  }

  full(folder, path) {
    if (path[0] === '/') return path;
    const start = folder === -100 ? this.cwd : this.open.get(folder).path;
    return (
      '/' +
      `${start}/${path}`
        .split('/')
        .filter((part) => part && part !== '.')
        .join('/')
    ).replace(/^\/\//, '/');
  }

  newDescriptor(value) {
    let fd = 3;
    while (this.open.has(fd)) fd++;
    this.open.set(fd, value);
    return fd;
  }

  /** What runModule() calls: { r: result, out: bytes for the program }. A call for a child has its number in `child`. */
  call = (number, args = [], data = null, outLength = 0, child = undefined) => {
    if (this.exitCode !== null) throw new Error(`Linux call ${number} after the end of the program`);
    const out = new Uint8Array(outLength || 0);
    const handler = child === undefined ? this.handlers[number] : this.childHandlers[number];
    if (!handler) return { r: ENOSYS, out: null };
    const r = handler(
      args,
      data,
      out,
      this.children.find((one) => one.pid === child),
    );
    return { r, out };
  };

  stat(file, out) {
    const view = new DataView(out.buffer, out.byteOffset);
    view.setUint32(24, file.mode, true);
    view.setBigUint64(48, BigInt(file.bytes?.length ?? 0), true);
    return 0;
  }

  openPath(path, flags, mode) {
    let file = this.files.get(path);
    if (!file && !(flags & 0x40)) return -2;
    if (file && file.mode === DIR && flags & 3) return -21;
    if (!file) this.files.set(path, (file = { mode: REGULAR | mode, bytes: new Uint8Array(0) }));
    if (flags & 0x200) file.bytes = new Uint8Array(0);
    return this.newDescriptor({ path, file, at: 0 });
  }

  read(fd, out) {
    const one = this.open.get(fd);
    if (!one) return -9;
    if (one.incoming) {
      const part = one.incoming.subarray(0, out.length);
      one.incoming = one.incoming.subarray(part.length);
      out.set(part);
      return part.length;
    }
    const part = one.file.bytes.subarray(one.at, one.at + out.length);
    out.set(part);
    one.at += part.length;
    return part.length;
  }

  write(fd, data) {
    const one = this.open.get(fd);
    if (!one) return -9;
    if (one.file.mode === TERMINAL) {
      this.output += decoder.decode(data);
      return data.length;
    }
    const room = Math.min(data.length, this.diskRoom);
    if (!room) return -28;
    this.diskRoom -= room;
    const bytes = new Uint8Array(one.at + room);
    bytes.set(one.file.bytes);
    bytes.set(data.subarray(0, room), one.at);
    one.file.bytes = bytes;
    one.at += room;
    return room;
  }

  connect(fd, address) {
    const ip = address.subarray(4, 8).join('.');
    const port = address[2] * 256 + address[3];
    if (!this.server) return -111;
    Object.assign(this.open.get(fd), { connected: true });
    this.connections.push({ ip, port, request: '', sends: 0 });
    return 0;
  }

  send(fd, data, flags) {
    const NO_SIGNAL = 0x4000; // without it a closed peer kills the program
    if (flags !== NO_SIGNAL) throw new Error('send without MSG_NOSIGNAL');
    const connection = this.connections.at(-1);
    connection.request += decoder.decode(data);
    connection.sends++;
    const reply = this.server(connection.request);
    if (reply) this.open.get(fd).incoming = encoder.encode(reply);
    return data.length;
  }

  rename(from, to) {
    if (!this.files.has(from)) return -2;
    const disk = (path) => (path.startsWith('/tmp/') ? 'tmp' : 'root');
    if (disk(from) !== disk(to)) return -18;
    this.files.set(to, this.files.get(from));
    this.files.delete(from);
    return 0;
  }

  /** The stub's one call for a whole spawn: 3 descriptors, then folder, paths, arguments, environment. */
  spawn([pathCount, argCount], data) {
    if (!this.fastSpawn) return ENOSYS;
    const strings = decoder.decode(data.subarray(12)).split('\0');
    const paths = strings.slice(1, 1 + pathCount);
    const path = paths.find((one) => this.files.has(one));
    if (!path) return -2;
    return this.addChild({ cwd: strings[0], path, argv: strings.slice(1 + pathCount, 1 + pathCount + argCount) });
  }

  addChild(child) {
    const pid = 500 + this.children.length;
    this.children.push({ pid, status: 0, ...child });
    return pid;
  }

  wait([pid, , options], out) {
    if (this.interruptedWaits-- > 0) return -4;
    const child = this.children.find((one) => one.pid === pid && !one.waited);
    if (!child) return -10;
    if (child.runs && options & WNOHANG) return 0;
    child.waited = true;
    if (out.length) new DataView(out.buffer).setInt32(0, child.status, true);
    return pid;
  }

  kill([pid, signal]) {
    if (!this.children.some((one) => one.pid === pid)) return -3;
    this.signals.push({ pid, signal });
    return 0;
  }

  terminal([fd, request], data, out) {
    if (this.open.get(fd)?.file?.mode !== TERMINAL) return -25;
    if (request === 0x5401) out.set(this.termios);
    if (request === 0x5402) this.termios = data.slice();
    if (request === 0x5413) new Uint16Array(out.buffer).set([24, 80, 640, 480]);
    return 0;
  }

  // Numbers of the calls: Linux x86-64, as in the stub.
  handlers = {
    0: ([fd], _data, out) => this.read(fd, out),
    1: ([fd], data) => this.write(fd, data),
    3: ([fd]) => (this.open.delete(fd) ? 0 : -9),
    5: ([fd], _data, out) => (this.open.has(fd) ? this.stat(this.open.get(fd).file ?? { mode: 0o140777 }, out) : -9),
    7: ([, , timeout], data) => {
      const incoming = this.open.get(new DataView(data.buffer).getInt32(0, true)).incoming;
      this.lastTimeout = timeout;
      return incoming ? 1 : 0;
    },
    8: ([fd, offset, from]) => {
      const one = this.open.get(fd);
      return (one.at = offset + [0, one.at, one.file.bytes.length][from]);
    },
    16: (args, data, out) => this.terminal(args, data, out),
    41: () => this.newDescriptor({ socket: true }),
    42: ([fd], data) => this.connect(fd, data),
    44: ([fd, , , flags], data) => this.send(fd, data, flags),
    57: () => this.addChild({}),
    61: (args, _data, out) => this.wait(args, out),
    62: (args) => this.kill(args),
    72: () => 0,
    79: (_args, _data, out) => {
      out.set(encoder.encode(this.cwd + '\0'));
      return this.cwd.length + 1;
    },
    231: ([code]) => {
      this.exitCode = code;
      return 0;
    },
    257: ([folder, path, flags, mode], data) => this.openPath(this.full(folder, text(data, path)), flags, mode),
    262: ([folder, path], data, out) => {
      const file = this.files.get(this.full(folder, text(data, path)));
      return file ? this.stat(file, out.subarray(4096)) : -2;
    },
    263: ([folder, path], data) => (this.files.delete(this.full(folder, text(data, path))) ? 0 : -2),
    264: ([from, path, to, path2], data) =>
      this.rename(this.full(from, text(data, path)), this.full(to, text(data, path2))),
    1001: (args, data) => this.spawn(args, data),
  };

  // Calls the host makes for a child between fork and execve.
  childHandlers = {
    80: ([path], data, _out, child) => {
      child.cwd = text(data, path);
      return 0;
    },
    59: ([path, argv], data, _out, child) => {
      child.path = text(data, path);
      if (!this.files.has(child.path)) return -2;
      const view = new DataView(data.buffer);
      child.argv = [];
      for (let at = argv - BASE; view.getBigUint64(at, true); at += 8)
        child.argv.push(text(data, Number(view.getBigUint64(at, true))));
      return 0;
    },
    231: ([code], _data, _out, child) => {
      child.status = code << 8;
      return 0;
    },
  };
}

/** What a program written in C sees: memory, and calls that take addresses. Each call gives its WASI error number. */
class Program {
  constructor(memory, imports) {
    this.memory = memory;
    this.wasi = imports.wasi_snapshot_preview1;
    this.terminal = imports.inksoc;
  }

  // Fixed places in the program's memory: two strings, a list of one buffer, an answer, and the buffer itself.
  static FIRST = 1024;
  static SECOND = 4096;
  static LIST = 8192;
  static ANSWER = 8256;
  static BUFFER = 65536;

  view = () => new DataView(this.memory.buffer);
  answer = () => this.view().getUint32(Program.ANSWER, true);
  bytes = (at, length) => new Uint8Array(this.memory.buffer, at, length).slice();

  put(at, content) {
    const bytes = typeof content === 'string' ? encoder.encode(content) : content;
    new Uint8Array(this.memory.buffer).set(bytes, at);
    return [at, bytes.length];
  }

  list(length) {
    this.view().setUint32(Program.LIST, Program.BUFFER, true);
    this.view().setUint32(Program.LIST + 4, length, true);
    return [Program.LIST, 1, Program.ANSWER];
  }

  open(path, { folder = 3, write = false, create = false } = {}) {
    const rights = write ? 0x40n : 2n;
    const name = this.put(Program.FIRST, path);
    const error = this.wasi.path_open(folder, 1, ...name, create ? 1 : 0, rights, 0n, 0, Program.ANSWER);
    return { error, fd: error ? -1 : this.answer() };
  }

  write(fd, content) {
    const [, length] = this.put(Program.BUFFER, content);
    return this.wasi.fd_write(fd, ...this.list(length));
  }

  read(fd, length = 4096) {
    const error = this.wasi.fd_read(fd, ...this.list(length));
    return { error, text: error ? '' : decoder.decode(this.bytes(Program.BUFFER, this.answer())) };
  }

  close = (fd) => this.wasi.fd_close(fd);
  seek = (fd, offset) => this.wasi.fd_seek(fd, BigInt(offset), 0, Program.ANSWER);
  move = (from, to) => this.wasi.path_rename(3, ...this.put(Program.FIRST, from), 3, ...this.put(Program.SECOND, to));
  goTo = (folder) => this.wasi.ashell_chdir(...this.put(Program.FIRST, folder));
  system = (command) => this.wasi.ashell_system(...this.put(Program.FIRST, command));

  where(room = 256) {
    const error = this.wasi.ashell_getcwd(Program.BUFFER, room, Program.ANSWER);
    return error || decoder.decode(this.bytes(Program.BUFFER, this.answer()));
  }

  /** One request line to the host channel, and its answer. */
  ask(request) {
    this.channel ??= this.open('/dev/inksoc').fd;
    this.write(this.channel, (typeof request === 'string' ? request : JSON.stringify(request)) + '\n');
    return JSON.parse(this.read(this.channel).text);
  }
}

/** Runs `body` as a program in `linux`. An error thrown in it fails the check instead of ending as a program's trap. */
function run(linux, body, options = {}) {
  const memory = new WebAssembly.Memory({ initial: 4 });
  const RealInstance = WebAssembly.Instance;
  const emptyModule = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  let result;
  let failure;
  const start = (imports) => () => {
    try {
      result = body(new Program(memory, imports));
    } catch (error) {
      failure = error;
    }
  };
  WebAssembly.Instance = function (_module, imports) {
    return { exports: { memory, _start: start(imports) } };
  };
  try {
    runModule({
      module: emptyModule,
      key: 'test',
      slots: new Map([['test', null]]),
      args: ['program', ...(options.args ?? [])],
      envs: options.envs ?? [],
      pid: options.pid,
      base: BASE,
      size: SIZE,
      sys: linux.call,
      spawn: 2,
    });
  } finally {
    WebAssembly.Instance = RealInstance;
  }
  if (failure) throw failure;
  if (linux.exitCode !== 0) throw new Error(`the program ended with ${linux.exitCode}: ${linux.output}`);
  return result;
}

// ---- Checks ----

const results = [];
function check(name, got, wanted) {
  const good = JSON.stringify(got) === JSON.stringify(wanted);
  results.push(good);
  console.log(
    `${good ? 'OK   ' : 'FAIL '}${name}${good ? '' : `: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`}`,
  );
}
function group(name, body) {
  try {
    body();
  } catch (error) {
    check(name, `threw ${error.message}`, 'no error');
  }
}
const sockets = (linux) => [...linux.open.values()].filter((one) => one.socket).length;

group('/dev/tcp', () => {
  const linux = new Linux();
  linux.server = (request) => (request.endsWith('\r\n\r\n') ? 'HTTP/1.1 200 OK\r\n\r\nhello' : null);
  const got = run(linux, (program) => {
    const { error, fd } = program.open('/dev/tcp/93.184.216.34/8080?t=2000');
    program.write(fd, 'GET / HTTP/1.1\r\n');
    const sentAtOnce = linux.connections[0].request;
    program.write(fd, '\r\n');
    const reply = program.read(fd).text;
    return { error, sentAtOnce, reply, end: program.read(fd).text, closed: program.close(fd) };
  });
  const { ip, port } = linux.connections[0];
  check('tcp: goes to the address and port in the path', { ip, port }, { ip: '93.184.216.34', port: 8080 });
  check('tcp: a write is sent at once, the reply comes back, then the end', got, {
    error: 0,
    sentAtOnce: 'GET / HTTP/1.1\r\n',
    reply: 'HTTP/1.1 200 OK\r\n\r\nhello',
    end: '',
    closed: 0,
  });
  check('tcp: "?t=" is the longest wait of a read, in ms', linux.lastTimeout, 2000);
  check('tcp: close closes the socket', sockets(linux), 0);
});

group('/dev/tcp, long data', () => {
  const linux = new Linux();
  linux.server = (request) => request.toUpperCase();
  const sent = 'abcdefghi '.repeat(2000);
  const got = run(linux, (program) => {
    const { fd } = program.open('/dev/tcp/localhost/80');
    program.write(fd, sent);
    let reply = '';
    for (let part = program.read(fd, 5000); part.text; part = program.read(fd, 5000)) reply += part.text;
    return reply;
  });
  check('tcp: "localhost" is 127.0.0.1', linux.connections[0].ip, '127.0.0.1');
  check('tcp: 20,000 bytes arrive complete in both directions', got === sent.toUpperCase(), true);
});

group('/dev/tcp, errors', () => {
  const silent = new Linux();
  silent.server = () => null;
  const waited = run(silent, (program) => program.read(program.open('/dev/tcp/10.0.0.1/80?t=50').fd));
  check('tcp: a server that says nothing gives "timed out" (73)', waited.error, 73);
  const refused = new Linux();
  const codes = run(refused, (program) =>
    ['10.0.0.1/80', '10.0.0.999/80', '10.0.0.1/0', '10.0.0.1/65536'].map((to) => program.open(`/dev/tcp/${to}`).error),
  );
  check('tcp: refused (14); a wrong address, port 0 and port 65536 are invalid (28)', codes, [14, 28, 28, 28]);
  check('tcp: a refused connection leaves no socket open', sockets(refused), 0);
});

group('mv between two disks', () => {
  const linux = new Linux();
  const content = Uint8Array.from({ length: 3 * SIZE + 17 }, (_, i) => (i * 7) & 255);
  linux.addFile('/tmp/new', content, 0o751);
  // longer than the new file: its end must go (O_TRUNC)
  linux.addFile('/root/old', 'older and different, and longer than the new file: '.repeat(1000));
  let opened;
  const error = run(linux, (program) => {
    const before = linux.open.size;
    const code = program.move('tmp/new', 'root/old');
    opened = linux.open.size - before;
    return code;
  });
  const moved = linux.files.get('/root/old');
  check('mv: works, the source is gone', { error, source: linux.files.has('/tmp/new') }, { error: 0, source: false });
  check('mv: same bytes', Buffer.from(moved.bytes).equals(Buffer.from(content)), true);
  const other = new Linux();
  other.addFile('/tmp/tool', 'x', 0o751);
  run(other, (program) => program.move('tmp/tool', 'root/tool'));
  check('mv: a new file keeps the permissions', (other.files.get('/root/tool').mode & 0o777).toString(8), '751');
  check('mv: no file stays open', opened, 0);
});

group('mv that cannot work', () => {
  for (const diskRoom of [SIZE, SIZE + 100]) {
    const full = new Linux({ diskRoom });
    full.addFile('/tmp/big', new Uint8Array(3 * SIZE));
    const error = run(full, (program) => program.move('tmp/big', 'root/big'));
    // Full in the middle of a piece: today the error is 29 (input/output), better would be 51. Either is fine here.
    check(`mv: no room after ${diskRoom} bytes is an error`, diskRoom === SIZE ? error === 51 : error > 0, true);
    const left = { source: full.files.get('/tmp/big')?.bytes.length, half: full.files.has('/root/big') };
    check('mv: ... the source stays, no half copy is left', left, { source: 3 * SIZE, half: false });
  }
  const linux = new Linux();
  linux.files.set('/tmp/folder', { mode: DIR });
  linux.addFile('/root/a', 'same disk');
  const codes = run(linux, (program) => [
    program.move('tmp/folder', 'root/folder'),
    program.move('tmp/missing', 'root/missing'),
    program.move('root/a', 'root/b'),
  ]);
  check('mv: a folder is "other disk" (75), a missing file 44, the same disk works', codes, [75, 44, 0]);
  check('mv: the folder stays where it was', linux.files.has('/tmp/folder'), true);
});

group('a-Shell: current folder', () => {
  const linux = new Linux({ cwd: '/root' });
  linux.addFile('/root/work/note', 'in work');
  const AT_CURRENT_FOLDER = -2;
  const got = run(linux, (program) => {
    const seen = [program.where()];
    for (const folder of ['work', '..', '/tmp', '/root/./work/']) seen.push(program.goTo(folder) || program.where());
    seen.push(program.goTo('missing'), program.where());
    const { fd } = program.open('note', { folder: AT_CURRENT_FOLDER });
    return { seen, note: program.read(fd).text, small: program.where(4), byFile: program.wasi.ashell_fchdir(fd) };
  });
  const folders = ['/root', '/root/work', '/root', '/tmp', '/root/work', 44, '/root/work'];
  check('a-Shell: chdir and getcwd agree; a missing folder (44) changes nothing', got.seen, folders);
  check('a-Shell: a relative path follows chdir', got.note, 'in work');
  check('a-Shell: too small a buffer is 68, fchdir is not there (52)', [got.small, got.byFile], [68, 52]);
});

for (const fastSpawn of [true, false])
  group(`a-Shell: system, ${fastSpawn ? 'one call' : 'older stub'}`, () => {
    const how = fastSpawn ? 'started in one call' : 'started step by step';
    const linux = new Linux({ cwd: '/root', fastSpawn });
    linux.interruptedWaits = 2;
    const error = run(linux, (program) => program.goTo('work') || program.system('echo "a b" > c'));
    const { path, argv, cwd, waited } = linux.children[0];
    check(
      `a-Shell: system runs the shell in the current folder (${how})`,
      [error, path, argv, cwd],
      [0, '/bin/sh', ['/bin/sh', '-c', 'echo "a b" > c'], '/root/work'],
    );
    check(`a-Shell: system waits for the end, also after a signal (${how})`, waited, true);
    linux.files.delete('/bin/sh');
    linux.exitCode = null;
    check(
      `a-Shell: without a shell system fails with 44 (${how})`,
      run(linux, (program) => program.system('ls')),
      44,
    );
    check(
      `a-Shell: the failed start leaves no child (${how})`,
      linux.children.every((one) => one.waited),
      true,
    );
  });

group('terminal', () => {
  const linux = new Linux();
  linux.addFile('/root/file', 'x');
  const got = run(linux, (program) => {
    const { terminal } = program;
    const at = Program.BUFFER;
    const size = terminal.tty_size(1, at) || [...new Uint16Array(program.bytes(at, 8).buffer)];
    const error = terminal.tty_get(0, at);
    const settings = program.bytes(at, 36);
    settings[12] = 99;
    program.put(at, settings);
    const { fd } = program.open('/root/file');
    const noTerminal = [fd, 77].map((one) => [
      terminal.tty_size(one, at),
      terminal.tty_get(one, at),
      terminal.tty_set(one, at),
    ]);
    return { size, error, first: settings[0], set: terminal.tty_set(0, at), noTerminal };
  });
  check('terminal: rows, columns and pixels', got.size, [24, 80, 640, 480]);
  check('terminal: settings are read and written', [got.error, got.first, got.set, linux.termios[12]], [0, 1, 0, 99]);
  check('terminal: a file and a closed number are no terminal (1)', got.noTerminal, [
    [1, 1, 1],
    [1, 1, 1],
  ]);
});

group('/dev/inksoc: pid, kill, seekfd', () => {
  const linux = new Linux();
  linux.addFile('/root/file', '0123456789');
  linux.addChild({ runs: true });
  const got = run(
    linux,
    (program) => {
      const { fd } = program.open('/root/file');
      const beforeSeek = program.ask({ op: 'seekfd' });
      program.seek(fd, 4);
      const afterSeek = [program.ask({ op: 'seekfd' }), program.ask({ op: 'seekfd' }).error];
      const rest = program.read(fd).text;
      program.seek(fd, 0);
      program.close(fd);
      return {
        pid: program.ask({ op: 'pid' }),
        kills: [{ pid: 500 }, { pid: 500, sig: 0 }, { pid: 500, sig: 9 }].map((one) =>
          program.ask({ op: 'kill', ...one }),
        ),
        noProcess: program.ask({ op: 'kill', pid: 999 }).error,
        beforeSeek: beforeSeek.error,
        afterSeek: [afterSeek[0].fd === fd, afterSeek[1]],
        rest,
        afterClose: program.ask({ op: 'seekfd' }).error,
      };
    },
    { pid: 321 },
  );
  check('pid: the number of the Linux process', got.pid, { pid: 321 });
  check('pid: an error (52) when it is not known', run(new Linux(), (program) => program.ask({ op: 'pid' })).error, 52);
  check('kill: answers 0', got.kills, [{ r: 0 }, { r: 0 }, { r: 0 }]);
  const signals = linux.signals.map((one) => one.signal);
  check('kill: 15 when no signal is named; 0 only asks if it is there', signals, [15, 0, 9]);
  check('kill: no such process is an error', got.noProcess > 0, true);
  check('seekfd: the file of the last seek, told once', got.afterSeek, [true, 8]);
  check('seekfd: nothing before a seek or after close (8)', [got.beforeSeek, got.afterClose], [8, 8]);
  check('seekfd: the seek itself works', got.rest, '456789');
});

group('/dev/inksoc: requests', () => {
  const linux = new Linux();
  const got = run(linux, (program) => {
    const wrong = [program.ask('not json').error, program.ask({ op: 'nothing' }).error];
    program.write(program.channel, '{"op":"spawn","argv":["sh","-c",');
    program.write(program.channel, '"true"]}\n{"op":"wait","pid":500}\n');
    const answers = program.read(program.channel).text.trim().split('\n');
    return { wrong, answers: answers.map((line) => JSON.parse(line)) };
  });
  check('requests: not JSON and an unknown one are invalid (28)', got.wrong, [28, 28]);
  check('requests: one line in two writes, two lines in one', got.answers, [{ pid: 500 }, { pid: 500, status: 0 }]);
  check('spawn: a name without "/" is searched in PATH', linux.children[0].path, '/bin/sh');
});

const failed = results.filter((good) => !good).length;
console.log('=== SUMMARY ===');
console.log(`${failed ? 'FAIL' : 'OK'} wasi-parts: ${results.length - failed}/${results.length} checks`);
process.exit(failed ? 1 : 0);
