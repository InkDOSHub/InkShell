// For inkwasi-bridge.mjs: the two sides of the bridge without Linux and without a browser. A Guest speaks the protocol of
// tools/inkwasi/inkwasi.c (its frames are described there), a FakeWorker stands for the Worker that runs the program.

const HEAD = 8;
const CALL_DATA = 64;
export const TYPE = { hello: 1, child: 2, data: 3, end: 4, reply: 5, need: 16, call: 17 };
export const EXIT = 231; // exit_group

export const text = (bytes) => new TextDecoder().decode(bytes);
export const ascii = (string) => new TextEncoder().encode(string);
export const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

/** Waits until `ready()` gives something, at most 3 real seconds (the timers of the bridge are simulated). */
export async function until(ready, what) {
  const start = performance.now();
  for (;;) {
    const value = ready();
    if (value) return value;
    if (performance.now() - start > 3000) throw new Error(`waited 3 s for ${what ?? ready}`);
    await nextTurn();
  }
}
/** Long enough for everything that waits for nothing but promises. */
export async function settle() {
  for (let i = 0; i < 30; i++) await nextTurn();
}

function frame(type, payload = new Uint8Array(0)) {
  const out = new Uint8Array(HEAD + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length, true);
  view.setUint32(4, type, true);
  out.set(payload, HEAD);
  return out;
}

/** A WebAssembly file: the header and custom sections { name: content }; another content is another file. */
export function wasmFile(sections = {}) {
  const parts = [0, 97, 115, 109, 1, 0, 0, 0];
  for (const [name, content] of Object.entries(sections)) {
    const body = [name.length, ...ascii(name), ...ascii(content)];
    const size = body.length < 128 ? [body.length] : [(body.length & 127) | 128, body.length >> 7];
    parts.push(0, ...size, ...body);
  }
  return Uint8Array.from(parts);
}

/** Stands for vm.vsock: `server.connect(conn)` is a new connection from the guest. */
export class Vsock {
  listen(port, connect) {
    this.port = port;
    this.connect = connect;
    return { close: () => (this.closed = true) };
  }
}

/** One process of the guest and its connection. */
export class Guest {
  /** `answer(call)` gives { r, out } for a call, or nothing: then the test answers with reply(). */
  constructor(vsock, { pid, answer = ({ data }) => ({ r: data.length }), slow = false }) {
    this.pid = pid;
    this.answer = answer;
    this.slow = slow; // its connection does not close by itself after exit_group
    this.asked = []; // the answers to HELLO: 1 = send the module
    this.calls = [];
    this.said = ''; // what was written to descriptor 2
    this.exit = null;
    this.hungUp = false; // the host closed the connection
    const readable = new ReadableStream({ start: (up) => (this.up = up) });
    const writable = new WritableStream({ write: (bytes) => this.receive(bytes) });
    vsock.connect({ readable, writable, close: () => (this.hungUp = true) });
  }
  send(type, payload) {
    this.up.enqueue(frame(type, payload));
  }
  /** `file`: { ino, bytes }; the size told is that of the bytes unless `size` says another. */
  hello({ ino, bytes, size = bytes.length, name = 't.wasm' }) {
    const info = ascii(`/bin/${name}\0${name}\0-x\0\0A=1\0`);
    const hello = new Uint8Array(56 + info.length);
    const view = new DataView(hello.buffer);
    view.setUint32(0, this.pid, true);
    view.setUint32(4, 1 << 20, true);
    view.setBigUint64(8, 4096n, true);
    view.setBigUint64(24, BigInt(ino), true);
    view.setBigUint64(32, BigInt(size), true);
    hello.set(info, 56);
    this.module = bytes;
    return this.send(TYPE.hello, hello);
  }
  child(parent) {
    const pids = new Uint32Array([this.pid, parent]);
    this.send(TYPE.child, new Uint8Array(pids.buffer));
  }
  reply(r, out = new Uint8Array(0)) {
    const payload = new Uint8Array(8 + out.length);
    new DataView(payload.buffer).setBigInt64(0, BigInt(r), true);
    payload.set(out, 8);
    this.send(TYPE.reply, payload);
  }
  hangUp() {
    try {
      this.up.close();
    } catch {} // closed before
  }
  sendModule() {
    this.send(TYPE.data, this.module);
    this.send(TYPE.end);
  }
  receive(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const type = view.getUint32(4, true);
    if (type === TYPE.need) {
      this.asked.push(bytes[HEAD]);
      if (bytes[HEAD] && this.module) this.sendModule();
      return;
    }
    const at = (offset) => view.getUint32(HEAD + offset, true);
    const a = Array.from({ length: 6 }, (_, i) => Number(view.getBigInt64(HEAD + 16 + 8 * i, true)));
    const call = { nr: at(0), outLen: at(4), a, data: bytes.slice(HEAD + CALL_DATA) };
    if (at(8) !== call.data.length) throw new Error(`a call says ${at(8)} bytes and brings ${call.data.length}`);
    if (call.nr === EXIT) {
      this.exit = a[0];
      if (!this.slow) this.hangUp();
      return;
    }
    this.calls.push(call);
    if (call.nr === 1 && a[0] === 2) this.said += text(call.data);
    const answer = this.answer(call);
    if (answer) this.reply(answer.r, answer.out);
  }
}

/** The Worker of a page. The test plays the program in it: call(), done(), crash(). */
export class FakeWorker {
  static made = [];
  static refuse = 0; // this many new ones end with an error at once, as WebKit does now and then
  static silent = 0; // the file of this many new ones never comes: no message, no error
  static alone = false; // of the Workers that load together only the first lives, as in WebKit behind a service worker
  static loading = 0;

  constructor(url, options) {
    this.url = String(url);
    this.options = options;
    this.started = []; // start messages, one per program
    this.ended = false; // terminate() was called
    this.number = FakeWorker.made.push(this);
    if (FakeWorker.refuse > 0) {
      FakeWorker.refuse--;
      setImmediate(() => this.crash('refused'));
    } else if (FakeWorker.silent > 0) FakeWorker.silent--;
    else if (FakeWorker.alone && FakeWorker.loading) setImmediate(() => this.crash('blocked'));
    else {
      FakeWorker.loading++;
      setImmediate(() => {
        FakeWorker.loading--;
        this.up = true;
        this.onmessage({ data: 'up' });
      });
    }
  }
  postMessage(message) {
    this.started.push(message);
    this.closes = 0;
  }
  /** A message to the page: it arrives later, as a real one does. */
  tell(message) {
    setImmediate(() => this.onmessage({ data: message }));
  }
  /** Closes a Linux fd as inkwasi-worker.js does when nobody needs the answer. */
  close(fd) {
    this.closes++;
    this.tell(fd);
  }
  terminate() {
    this.ended = true;
  }
  get start() {
    return this.started.at(-1);
  }
  /** One Linux call of the program, as inkwasi-worker.js makes it: { gone } or { r, out }. */
  async call(nr, a = [], data = null, outLen = 0, to = this.start.pid) {
    const { sab } = this.start;
    const state = new Int32Array(sab, 0, 8);
    const numbers = new Float64Array(sab, 32, 7);
    const bytes = new Uint8Array(sab, 128);
    state.set([to, nr, outLen, data ? data.length : 0], 1);
    for (let i = 0; i < 6; i++) numbers[i] = a[i] || 0;
    if (data) bytes.set(data);
    state[7] = this.closes;
    Atomics.store(state, 0, 1);
    this.tell('call');
    while (Atomics.load(state, 0) !== 2) {
      if (this.ended) return { killed: true };
      await nextTurn();
    }
    const answer = state[5] ? { gone: true } : { r: numbers[6], out: bytes.slice(0, state[6]) };
    Atomics.store(state, 0, 0);
    return answer;
  }
  done(message = {}) {
    this.onmessage({ data: { type: 'done', code: 0, ...message } });
  }
  crash(message) {
    this.onerror({ message, preventDefault() {} });
  }
  /** The program calls exit_group and its Worker says that it is done. */
  async exit(code = 0) {
    await this.call(EXIT, [code]);
    this.done({ code });
  }
}
