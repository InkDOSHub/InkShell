// The connection of one guest process to inkwasi.js: frames (length, type, bytes) in both directions.
export class Reader {
  constructor(rs) {
    this.r = rs.getReader();
    this.q = [];
    this.n = 0;
    this.h8 = new Uint8Array(8); // X86-WINE-GARBAGE: frame heads are read into this (no new array per frame)
    this.hv = new DataView(this.h8.buffer);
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
    this.take(8, this.h8);
    return { len: this.hv.getUint32(0, true), type: this.hv.getUint32(4, true) };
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
    conn.ownedWrites = true; // X86-WINE-GARBAGE: every frame written here is new and never touched after: the SDK keeps it without a copy
    this.w = conn.writable.getWriter();
    this.closed = false;
    this.waits = []; // who waits for an answer; the stub answers in order
    this.intos = []; // where each waiting answer's bytes go (null: a new array)
  }
  send(type, payload) {
    const b = new Uint8Array(8 + payload.length),
      d = new DataView(b.buffer);
    d.setUint32(0, payload.length, true);
    d.setUint32(4, type, true);
    b.set(payload, 8);
    return this.w.write(b).catch(() => {});
  }
  /** One call to the stub; its REPLY resolves { r, out }. X86-WINE-GARBAGE: `into` (optional) is where the reply's bytes go
   *  (the caller's shared buffer: out is then a view of it), and the frame is written as it is made (no second copy in send):
   *  the page's main thread kept 2-3 copies of every byte that crossed, collected only by WebKit's timed full collection. */
  call(nr, a, data, outLen, into) {
    if (this.closed) return Promise.resolve({ closed: true });
    const dl = data ? data.length : 0,
      n = 72 + dl;
    // no call waits for its answer: the guest has read every frame written before (its answer came after it), so the frame
    // array of the last call can hold this one (up to 256 KB; the SDK keeps a written chunk at most until the guest read it)
    let b, d;
    if (!this.waits.length && n <= 262144) {
      if (!(this.fb?.length >= n)) {
        this.fb = new Uint8Array(Math.max(n, 16384));
        this.fv = new DataView(this.fb.buffer);
      }
      b = this.fb.subarray(0, n);
      d = this.fv;
    } else {
      b = new Uint8Array(n);
      d = new DataView(b.buffer);
    }
    d.setUint32(0, 64 + dl, true);
    d.setUint32(4, 17, true);
    d.setUint32(8, nr, true);
    d.setUint32(12, outLen, true);
    d.setUint32(16, dl, true);
    for (let i = 0; i < 6; i++) d.setBigInt64(24 + 8 * i, BigInt(Math.trunc(Number(a[i] || 0))), true);
    if (dl) b.set(data, 72);
    return new Promise((res) => {
      this.waits.push(res);
      this.intos.push(into || null);
      this.w.write(b).catch(() => {});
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
    const rd = this.reader;
    for (;;) {
      const h = await rd.head().catch(() => null);
      if (!h || !(await rd.need(h.len).catch(() => false))) break;
      if (h.type === 5 && h.len >= 8 && this.waits.length) {
        const w = this.waits.shift(),
          into = this.intos.shift(),
          n = h.len - 8;
        rd.take(8, rd.h8);
        const r = Number(rd.hv.getBigInt64(0, true));
        // READ-COPY (20/12): a view, not a copy [Node 64 MB WASM cat > /dev/null: median 303 -> 211 ms]; X86-WINE-GARBAGE: into the
        // caller's buffer when it gave one that holds it (nothing new on the page's heap)
        w({ r, out: n > 0 ? (into && n <= into.length ? rd.take(n, into).subarray(0, n) : rd.take(n)) : null });
      } else {
        rd.take(h.len);
        if (h.type === 7) this.signal(); // X86-BRIDGE-SIG: the stub caught a signal of its program
      }
    }
    this.closed = true;
    this.intos.length = 0;
    for (const w of this.waits.splice(0)) w({ closed: true });
    try {
      this.conn.close();
    } catch {}
    onEnd();
  }
}
