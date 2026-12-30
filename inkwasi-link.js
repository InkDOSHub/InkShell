// The connection of one guest process to inkwasi.js: frames (length, type, bytes) in both directions.
export class Reader {
  constructor(rs) {
    this.r = rs.getReader();
    this.q = [];
    this.n = 0;
  }
  async need(n) {
    while (this.n < n) {
      const { value, done } = await this.r.read();
      if (done) return false;
      if (value.length) {
        this.q.push(value);
        this.n += value.length;
      }
    }
    return true;
  }
  take(n, into, at = 0) {
    const out = into || new Uint8Array(n);
    let o = 0;
    while (o < n) {
      const c = this.q[0],
        k = Math.min(c.length, n - o);
      out.set(c.subarray(0, k), at + o);
      o += k;
      if (k === c.length) this.q.shift();
      else this.q[0] = c.subarray(k);
    }
    this.n -= n;
    return out;
  }
  async head() {
    if (!(await this.need(8))) return null;
    const h = this.take(8),
      d = new DataView(h.buffer);
    return { len: d.getUint32(0, true), type: d.getUint32(4, true) };
  }
  async frame(into, at) {
    const h = await this.head();
    if (!h || !(await this.need(h.len))) return null;
    h.p = this.take(h.len, into && h.type === 3 ? into : null, at);
    return h;
  }
}

/** One guest process (a program's stub or a fork of it): its connection, its calls in order. */
export class Link {
  constructor(conn, reader) {
    this.conn = conn;
    this.reader = reader;
    this.w = conn.writable.getWriter();
    this.closed = false;
    this.waits = []; // who waits for an answer; the stub answers in order
  }
  send(type, payload) {
    const b = new Uint8Array(8 + payload.length),
      d = new DataView(b.buffer);
    d.setUint32(0, payload.length, true);
    d.setUint32(4, type, true);
    b.set(payload, 8);
    return this.w.write(b).catch(() => {});
  }
  call(nr, a, data, outLen) {
    if (this.closed) return Promise.resolve({ closed: true });
    const dl = data ? data.length : 0,
      p = new Uint8Array(64 + dl),
      d = new DataView(p.buffer);
    d.setUint32(0, nr, true);
    d.setUint32(4, outLen, true);
    d.setUint32(8, dl, true);
    for (let i = 0; i < 6; i++) d.setBigInt64(16 + 8 * i, BigInt(Math.trunc(Number(a[i] || 0))), true);
    if (dl) p.set(data, 64);
    return new Promise((res) => {
      this.waits.push(res);
      this.send(17, p);
    });
  }
  /** X86-BRIDGE-SIG: frame 7 (inkwasi.c): raise the flag the program's x86 Worker looks at; one that comes before the Worker's
   *  flag is known is kept for it (sigTo). */
  signal() {
    if (!this.sig) return void (this.sigEarly = true);
    Atomics.store(this.sig, 0, 1);
    Atomics.notify(this.sig, 0);
  }
  sigTo(sab) {
    this.sig = new Int32Array(sab);
    if (this.sigEarly) this.signal();
  }
  /** Reads REPLY frames until the connection ends; then onEnd. */
  async loop(onEnd) {
    for (;;) {
      const f = await this.reader.frame().catch(() => null);
      if (!f) break;
      if (f.type === 5 && this.waits.length) {
        const d = new DataView(f.p.buffer, f.p.byteOffset),
          r = Number(d.getBigInt64(0, true)),
          w = this.waits.shift();
        // READ-COPY (20/12): a view, not a copy: f.p is this frame's own new array (Reader.take); a 1 MiB read was copied once more here
        // [Node 64 MB WASM cat > /dev/null: median 303 -> 211 ms]
        w({ r, out: f.p.length > 8 ? f.p.subarray(8) : null });
      } else if (f.type === 7) this.signal(); // X86-BRIDGE-SIG: the stub caught a signal of its program
    }
    this.closed = true;
    for (const w of this.waits.splice(0)) w({ closed: true });
    try {
      this.conn.close();
    } catch {}
    onEnd();
  }
}
