// What: makes WebKit free the relay's used-up messages early, so the tab needs less memory.
// Never: use names from outside install(): that function is also sent to a Worker as text.
/* items H1 (measure) and H2 (default on in WebKit): make WebKit collect the Wisp garbage early with a short allocation burst.
   ?ukgc=off|worker|page (WebKit default: worker; elsewhere off). H1 [CI-WebKit 27.2], 60 MB wget stage peak PSS: off 1295/1162 MB,
   worker 834/911 (anon -350 MB), page mixed. The Wisp WebSocket lives in the SDK's inline kernel Worker (F1 finding), so
   the page never sees it (F2 hooked window.WebSocket: 0 bursts). Here `Blob` is wrapped before the SDK builds its Worker and a small
   prefix is put in front of the worker source: it wraps the Worker's WebSocket to count received bytes; every 16 MB received it runs
   a burst IN THE WORKER (mode worker) or asks the page to run the same burst (mode page). Burst = 48 x 1 MB ArrayBuffers (counted as
   extra memory by the JS heap, the trigger of a full collection) + 200k small objects, all dropped at once.
   H2 round 2: the peak moved to apk installs (disk writes, not only network), so a second trigger: a 1 s timer in the Worker that
   fires late (>= 60 ms: the kernel kept the Worker busy) 4 times runs the same burst (worker mode); an idle guest costs nothing.
   H3 (test): mode both = worker as above + the same busy timer on the page (its own JS heap: WASM programs, file channel, terminal).
   H3 round 2: ?ukgcmb=N = burst every N MB received (default 4, was 16; nodejs install = 25 MB in 6 s outran it).
   Counters go to the page over BroadcastChannel (window.__uk.gc).
   NET-AFTER (owner's iPhone 4/12: the self-test's 64 MB download stopped after 4-6 s in 4 of 5 runs): the last 8 WebSocket closes
   (code, reason) and Wisp CLOSE packets (reason byte: 0x02 voluntary, 0x03 network error, 0x43 timeout, 0x49 throttled) go in stats.closes. */
// GC-RATE (#319, 320 MB, 4 runs each): whole-sequence peak 1 MB 1076, 2 MB 1085, 4 MB 1159 avg; 2 MB = same gain as 1
// MB with half the bursts. H3 round 2: 4 MB (nodejs install 25 MB in 6 s): peak 1059 vs 1168 MB at 16 MB, ~4 ms per
// burst
const EVERY = 2 << 20;
// item APK-RESUME (owner 7/12): the relay refuses CONNECTs past 60 per minute per session (Wisp CLOSE 0x49, the session stays) and
// the guest's retries then reset until the window ends. A session that threw 0x49 is closed the same way once idle (at most once
// per 3 s) so the SDK opens a new one with a fresh window; a socket closed (1006/1008) before it received anything (token refused)
// asks the page for a fresh token URL (needFresh).
// item NET-A1 (12/12, net2 red 23 of 30): a session that dies while a stream is open (the free relay cuts sessions: 1006 mid-download)
// left the guest's TCP stream open, so wget could wait for its timeout. The SDK only learns that a
// stream ended from a Wisp CLOSE, so on a close with streams still open each one gets a CLOSE 0x03 (network error) first, as the relay
// would send: the guest's socket fails at once and wget -c / apk's resume (APK-RESUME2) continue on a new session (net2: a session
// cut at 52 MB failed wget in 11 s instead of 300 s). Round 5: the "146 MB stall" was no stall: in those runs dl-cdn.alpinelinux.org
// reached the free CI relay at exactly 0.5 MB/s (300 s wget timeout x 0.5 MB/s = 146 MB); s.socks (rx, open streams, seconds since
// the last data/message, state) is the per-socket view the net2 test prints.
const ROTATE = 96 << 20;
// The allocation burst: 48 x 1 MB and 200k small objects, all dropped at once.
function burst() {
  const buffers = [];
  for (let i = 0; i < 48; i++) {
    const b = new Uint8Array(1 << 20);
    b[0] = i;
    buffers.push(b);
  }
  const objects = [];
  for (let i = 0; i < 200000; i++) objects.push({ i });
  return buffers.length + objects.length;
}

// Runs in the SDK's Worker, in front of its own code: sent there as text, so it may use only its arguments.
function watchWorker(mode, every, rotate, burst) {
  const c = (() => {
    try {
      return new BroadcastChannel('inksoc-gc');
    } catch (e) {
      return null;
    }
  })();
  const s = { mode: mode, rx: 0, next: every, bursts: 0, ms: 0, sockets: 0, closes: [], rotations: 0, fresh: 0 };
  const P = () => {
    if (c)
      c.postMessage({
        stats: {
          mode: s.mode,
          rxMB: Math.round(s.rx / 1048576),
          bursts: s.bursts,
          busyBursts: s.busyBursts || 0,
          ms: Math.round(s.ms),
          sockets: s.sockets,
          closes: s.closes,
          rotations: s.rotations,
          fresh: s.fresh,
          maxLate: s.maxLate || 0,
          socks: s.socks || [],
        },
      });
  };
  const K = (o) => {
    o.t = Math.round(performance.now() / 1000);
    o.rxKB = Math.round(s.rx / 1024);
    s.closes.push(o);
    if (s.closes.length > 16) s.closes.shift();
    P();
  };
  let tok = null,
    thrAt = -1e9;
  const live = new Set();
  const R = (w, x) => {
    live.delete(w);
    s.rotations++;
    K(x);
    const f = w.onclose;
    w.onclose = null;
    try {
      w.close(1000, 'rotate');
    } catch (e) {}
    if (f)
      try {
        f.call(w, new Event('close'));
      } catch (e) {}
  };
  if (c)
    c.addEventListener('message', (e) => {
      if (e.data && e.data.relayUrl) tok = e.data.relayUrl;
    });
  const sid = (u) => (u[1] | (u[2] << 8) | (u[3] << 16) | (u[4] << 24)) >>> 0;
  const Z = (w) => {
    const m = w.__ink;
    if (!m.open.size) return;
    const ids = [...m.open];
    m.open.clear();
    for (const i of ids) {
      const b = new Uint8Array([4, i & 255, (i >>> 8) & 255, (i >>> 16) & 255, (i >>> 24) & 255, 3]);
      try {
        w.dispatchEvent(new MessageEvent('message', { data: b.buffer }));
      } catch (x) {}
    }
  };
  const W = self.WebSocket;
  if (W) {
    self.WebSocket = class extends W {
      constructor(u, ...a) {
        if (tok && typeof u === 'string') {
          try {
            const x = new URL(u),
              y = new URL(tok);
            if (x.host === y.host && x.pathname === y.pathname && u !== tok) {
              u = tok;
              s.fresh++;
            }
          } catch (e) {}
        }
        super(u, ...a);
        s.sockets++;
        const m = (this.__ink = {
          rx: 0,
          open: new Set(),
          last: performance.now(),
          data: performance.now(),
          win: 0,
          winAt: performance.now(),
          rate: 0,
        });
        live.add(this);
        this.addEventListener('close', (e) => {
          live.delete(this);
          K({ ws: e.code, why: String(e.reason || '').slice(0, 40), clean: e.wasClean, open: m.open.size });
          Z(this);
          if (c && m.rx === 0 && (e.code === 1006 || e.code === 1008)) c.postMessage({ needFresh: 1 });
        });
        this.addEventListener('message', (e) => {
          const d = e.data,
            n = (d && (d.byteLength || d.size || d.length)) || 0;
          s.rx += n;
          m.rx += n;
          m.last = performance.now();
          if (n > 16) {
            m.data = m.last;
            m.win += n;
            if (m.last - m.winAt >= 5000) {
              m.rate = m.win / (m.last - m.winAt);
              m.win = 0;
              m.winAt = m.last;
            }
          }
          if (d instanceof ArrayBuffer && d.byteLength >= 6 && d.byteLength < 16) {
            const u = new Uint8Array(d);
            if (u[0] === 4) {
              m.open.delete(sid(u));
              K({ wisp: '0x' + u[5].toString(16), sid: sid(u) });
              if (u[5] === 0x49 && sid(u) !== 0) {
                m.thr = 1;
                const q = performance.now();
                if (m.open.size === 0 && q - thrAt > 3000) {
                  thrAt = q;
                  R(this, { rotate: Math.round(m.rx / 1048576), thr: 1 });
                }
              }
            }
          }
          if (s.rx < s.next) return;
          s.next = s.rx + every;
          if (s.mode !== 'page') {
            const t = performance.now();
            burst();
            s.ms += performance.now() - t;
            s.bursts++;
          } else if (c) c.postMessage({ burst: 1 });
          P();
        });
      }
      send(d) {
        try {
          const u =
            d instanceof ArrayBuffer
              ? new Uint8Array(d)
              : ArrayBuffer.isView(d)
                ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
                : null;
          if (u && u.length >= 5) {
            if (u[0] === 1) this.__ink.open.add(sid(u));
            else if (u[0] === 4) this.__ink.open.delete(sid(u));
          }
        } catch (e) {}
        return super.send(d);
      }
    };
  }
  let last = performance.now(),
    busy = 0,
    tick = 0;
  setInterval(() => {
    const n = performance.now(),
      late = n - last - 1000;
    last = n;
    try {
      s.socks = [...live].map((w) => {
        const m = w.__ink;
        return {
          rxMB: Math.round(m.rx / 1048576),
          open: m.open.size,
          dataS: Math.round((n - m.data) / 1000),
          msgS: Math.round((n - m.last) / 1000),
          rate: Math.round(m.rate),
          rs: w.readyState,
        };
      });
      if (++tick % 5 === 0) P();
    } catch (e) {
      s.socks = [{ err: String(e).slice(0, 80) }];
      P();
    }
    if (late > (s.maxLate || 0)) {
      s.maxLate = Math.round(late);
      if (late > 5000) K({ late: Math.round(late / 1000) });
    }
    for (const w of live) {
      const m = w.__ink;
      if (
        w.readyState === 1 &&
        (m.rx >= rotate || (m.thr && n - thrAt > 3000)) &&
        m.open.size === 0 &&
        n - m.last > 1500
      ) {
        if (m.thr) thrAt = n;
        R(w, { rotate: Math.round(m.rx / 1048576), thr: m.thr || 0 });
      }
    }
    if (late < 60) return;
    if (++busy < 4) return;
    busy = 0;
    if (s.mode !== 'page') {
      const t = performance.now();
      burst();
      s.ms += performance.now() - t;
      s.busyBursts = (s.busyBursts || 0) + 1;
    }
    P();
  }, 1000);
  return s;
}

const prefix = (mode, every, rot) =>
  `const __inkGC=(${watchWorker})(${JSON.stringify(mode)},${every},${rot},${burst});\n`;

export function install(mode, info, every = EVERY, rot = ROTATE) {
  // rot: NET-A1 ?ukrot=0 (debug) = never rotate
  const B0 = window.Blob;
  Object.assign(info, { mode, everyMB: every >> 20, patched: 0, pageBursts: 0, pageMs: 0, stats: null });
  window.Blob = class extends B0 {
    constructor(parts, opts) {
      if (
        Array.isArray(parts) &&
        parts.length === 1 &&
        typeof parts[0] === 'string' &&
        parts[0].startsWith('/*unkernel-worker:web*/')
      ) {
        parts = [
          parts[0].replace('/*unkernel-worker:web*/', () => '/*unkernel-worker:web*/' + prefix(mode, every, rot)),
        ];
        info.patched++;
      }
      super(parts, opts);
    }
  };
  if (mode === 'both') {
    let last = performance.now(),
      busy = 0;
    setInterval(() => {
      const n = performance.now(),
        late = n - last - 1000;
      last = n;
      if (late < 60 || ++busy < 4) return;
      busy = 0;
      const t = performance.now();
      burst();
      info.pageMs += performance.now() - t;
      info.pageBursts++;
    }, 1000);
  }
  try {
    const bc = new BroadcastChannel('inksoc-gc');
    bc.onmessage = (e) => {
      if (e.data && e.data.stats) info.stats = e.data.stats;
      if (e.data && e.data.burst && mode === 'page') {
        const t = performance.now();
        burst();
        info.pageMs += performance.now() - t;
        info.pageBursts++;
      }
    };
  } catch (e) {}
}
