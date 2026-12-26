// What: spreads the engine's one relay connection over several sessions.
// Never: use names from outside relayMux() (it is also sent to a Worker as text), or change WebSockets that are not the relay's.
/* Item NET-DROP: one relay connection for the SDK, several real sessions behind it.
   Measured on our relay (22/12, wisp-ci): one session opens 50 guest connections (25 to a Cloudflare-hosted host, which costs two), then
   answers every new one with CLOSE 0x42 for as long as the session lives. The SDK keeps one session, and a program with a connection
   always open (Claude Code) kept it forever: no new connection until the page was loaded again. Here the SDK's WebSocket is a front:
   - a new guest connection goes to a new session once the current one has opened `max` of them (our relay only), received 96 MB,
     refused one for its limits, or stopped answering. The old session stays until its last connection ends.
   - a new session tries the page's relays in order, ours first, with the newest token the page has.
   - a session that ends gives each of its open connections a CLOSE, so the guest's program fails at once (as NET-A1 does).
   - the page gets every change over BroadcastChannel (window.__uk.relayLog, the Network card).
   Used in the kernel Worker (as text, after gcprobe.js) and in the page (kernel in the page). Everything else that opens a WebSocket
   gets the browser's own. */
import { workerText } from './uk-worker-text.js?v=1';

export function relayMux(cfg) {
  // self-contained: it is also sent to the Worker as text
  const Real = self.WebSocket;
  if (!Real) return;
  const bare = (u) => {
    try {
      const x = new URL(u);
      x.search = '';
      return x.href;
    } catch (e) {
      return String(u);
    }
  };
  const own = (u) => {
    try {
      return new RegExp(cfg.own).test(new URL(u).hostname);
    } catch (e) {
      return false;
    }
  };
  const urls = new Map(cfg.urls.map((u) => [bare(u), u])); // relay -> its address with the newest token
  let bc = null;
  try {
    bc = new BroadcastChannel('inksoc-gc');
  } catch (e) {}
  if (bc)
    bc.addEventListener('message', (e) => {
      const u = e.data && e.data.relayUrl;
      if (u && urls.has(bare(u))) urls.set(bare(u), u);
    });
  const tell = (o) => {
    if (bc) bc.postMessage({ relayEv: { at: Date.now(), ...o } });
  };
  const bad = new Map();
  let mute = 0; // relay -> not before (ms); sessions of our relay in a row that never answered
  const TICK = cfg.tick || 5000,
    UP_MS = 4000,
    ROTATE = 96 << 20;
  const frame = (type, id, last) => {
    const b = new Uint8Array(last == null ? 5 : 6);
    b[0] = type;
    new DataView(b.buffer).setUint32(1, id, true);
    if (last != null) b[5] = last;
    return b;
  };
  const idOf = (u) => (u[1] | (u[2] << 8) | (u[3] << 16) | (u[4] << 24)) >>> 0;
  const PROBE = new Uint8Array([1, 255, 255, 255, 255, 1, 1, 0, ...new TextEncoder().encode('localhost')]); // CONNECT, an id the guest never uses
  class Front {
    constructor(url) {
      this.binaryType = 'arraybuffer';
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      this.all = new Set();
      this.wait = new Map();
      this.cur = null;
      this.opening = false;
      this.over = false;
      this.failAt = -1e9;
      this.settled = false;
      const b = bare(url);
      this.timer = setInterval(() => this.tick(), TICK);
      if (urls.size > 1 && (bad.get(b) || 0) > Date.now())
        setTimeout(() => this.end(), 0); // it did not answer a moment ago: the next one
      else
        this.open(b, (s) => {
          if (s) this.cur = s;
          else this.end();
        });
    }
    get readyState() {
      return this.over ? 3 : this.settled ? 1 : 0;
    }
    get bufferedAmount() {
      let n = 0;
      for (const s of this.all) n += s.ws.bufferedAmount || 0;
      return n;
    }
    // one real session; done(session) once the relay said hello, done(null) when it failed
    open(b, done) {
      const s = {
        b,
        own: own(b),
        ws: null,
        up: false,
        opens: 0,
        rx: 0,
        ids: new Set(),
        spent: false,
        asked: false,
        quiet: 0,
        no: 0,
      };
      let t = 0;
      const first = (v) => {
        if (!done) return;
        clearTimeout(t);
        const f = done;
        done = null;
        f(v);
      };
      try {
        const u = urls.get(b);
        // NET-CF: our relay then says which way each stream's bytes come (direct, anura or mercurywork), 1 small packet per stream
        s.ws = new Real(s.own ? u + (u.includes('?') ? '&' : '?') + 'legs=1' : u);
      } catch (e) {
        setTimeout(() => first(null), 0);
        return;
      }
      s.ws.binaryType = 'arraybuffer';
      this.all.add(s);
      s.drop = (code, why) => {
        // the session is over, or given up
        if (!this.all.delete(s)) return;
        s.ws.onclose = s.ws.onmessage = null;
        try {
          s.ws.close();
        } catch (e) {}
        if (!this.over)
          tell({ relay: b, ev: s.up ? 'closed' : 'refused', code, why, open: s.ids.size, opens: s.opens });
        if (!s.up && s.own && code !== 0 && bc && !this.over) bc.postMessage({ needFresh: 1 }); // refused before a word: maybe the token
        const ids = [...s.ids];
        s.ids.clear();
        for (const id of ids) this.give(frame(4, id, 3));
        if (this.cur === s) this.cur = null;
        if (!s.up) first(null);
        else if (!this.all.size && !this.opening) this.end();
      };
      s.ws.onclose = (e) => s.drop((e && e.code) || 0, String((e && e.reason) || '').slice(0, 60));
      s.ws.onerror = () => {};
      s.ws.onmessage = (e) => {
        const u = new Uint8Array(e.data);
        if (u.length < 5) return;
        s.rx += u.length;
        s.asked = false;
        s.quiet = 0;
        const id = idOf(u);
        if (!s.up) {
          if (u.length < 9 || u[0] !== 3) return;
          s.up = true;
          tell({ relay: b, ev: 'connected' });
          first(s);
          if (!this.settled) {
            this.settled = true;
            this.give(u);
          }
          return;
        }
        if (s.own) mute = 0;
        if (u[0] === 0xf0) {
          if (s.own) tell({ relay: b, ev: 'leg', leg: u[5] }); // never for the engine: it is not Wisp
          return;
        }
        if (!s.ids.has(id)) return;
        if (u[0] === 4) {
          s.ids.delete(id);
          // 0x42 = this host cannot be reached, or no more connections here: the second one in a row counts as the limit
          s.no = u[5] === 0x42 ? s.no + 1 : 0;
          // two refusals in a row are the relay's limit only once it can be reached (25 opens at the least on ours): before that, a closed port
          const full = s.no >= 2 && (!s.own || s.opens >= 10);
          if ((u[5] === 0x49 || full) && !s.spent) {
            s.spent = true;
            tell({ relay: b, ev: 'limit', code: u[5], opens: s.opens });
          }
        } else s.no = 0;
        this.give(u);
        this.drained(s);
      };
      t = setTimeout(() => s.drop(0, 'no answer'), this.settled ? UP_MS : 11000); // the first one: the SDK has its own clock (3 s, 10 s)
    }
    give(u) {
      if (this.onmessage && !this.over)
        this.onmessage({ data: u.byteOffset || u.byteLength !== u.buffer.byteLength ? u.slice().buffer : u.buffer });
    }
    full(s) {
      return s.spent || s.rx > ROTATE || (s.own && s.opens >= cfg.max);
    }
    drained(s) {
      if (s !== this.cur && s.up && !s.ids.size && this.all.has(s)) s.drop(1000, 'changed');
    }
    // the next session: the page's relays in order, the ones that did not answer a moment ago last
    next() {
      if (this.opening || this.over || performance.now() - this.failAt < 5000) return;
      this.opening = true;
      const now = Date.now(),
        list = [...urls.keys()].sort((a, b) => ((bad.get(a) || 0) > now) - ((bad.get(b) || 0) > now));
      const go = () => {
        if (this.over) return;
        if (!list.length) {
          this.opening = false;
          this.failAt = performance.now();
          this.flush();
          if (!this.all.size) this.end();
          return;
        }
        this.open(list.shift(), (s) => {
          if (!s) return go();
          const old = this.cur;
          this.opening = false;
          this.cur = s;
          if (old) {
            old.spent = true;
            this.drained(old);
          }
          this.flush();
        });
      };
      go();
    }
    flush() {
      const w = [...this.wait];
      this.wait.clear();
      for (const [id, frames] of w) {
        if (!this.cur || this.full(this.cur)) this.next();
        if ((!this.cur || this.full(this.cur)) && this.opening) this.wait.set(id, frames);
        else if (this.cur) for (const f of frames) this.put(this.cur, id, f);
        else this.give(frame(4, id, 3));
      }
    }
    put(s, id, u) {
      if (u[0] === 1) {
        s.ids.add(id);
        s.opens++;
        s.asked = true;
      } else if (u[0] === 4) s.ids.delete(id);
      try {
        s.ws.send(u);
      } catch (e) {}
    }
    send(d) {
      const u = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength),
        id = idOf(u);
      if (u[0] === 1) {
        if (!this.cur || this.full(this.cur)) this.next();
        if ((!this.cur || this.full(this.cur)) && this.opening) {
          this.wait.set(id, [u]);
          return;
        }
        if (!this.cur) {
          setTimeout(() => this.give(frame(4, id, 3)), 0);
          return;
        }
        this.put(this.cur, id, u);
        if (this.cur.own && this.cur.opens >= cfg.max - 5) this.next(); // ready before it is needed
        return;
      }
      const w = this.wait.get(id);
      if (w) {
        if (u[0] === 4) this.wait.delete(id);
        else w.push(u);
        return;
      }
      for (const s of this.all)
        if (s.ids.has(id)) {
          this.put(s, id, u);
          this.drained(s);
          return;
        }
    }
    // A relay answers a CONNECT within seconds. One that says nothing at all after it gets no new connections; ours, which always
    // answers within 18 s (relay/worker.js), is given up after 6 ticks. Ticks, not time: a sleeping page does not count.
    tick() {
      for (const s of [...this.all]) {
        if (!s.up || !s.asked) continue;
        s.quiet++;
        // ask first: a host that never answers is not a silent relay. Ours refuses this one (port 1) at once, without an outgoing request
        if (s.quiet === 1 && s.own) {
          try {
            s.ws.send(PROBE);
          } catch (e) {}
        }
        if (s.quiet === 2) {
          if (s.own && ++mute >= 2) bad.set(s.b, Date.now() + 120000);
          tell({ relay: s.b, ev: 'silent', opens: s.opens });
          if (s === this.cur) {
            s.spent = true;
            this.next();
          }
        }
        if (s.quiet >= 6 && s.own) s.drop(0, 'silent');
      }
    }
    end() {
      if (this.over) return;
      const f = this.onclose;
      this.close();
      if (f) f({ code: 1006 });
    }
    close() {
      if (this.over) return;
      this.over = true;
      clearInterval(this.timer);
      for (const s of [...this.all]) s.drop(1000, 'end');
    }
  }
  self.WebSocket = new Proxy(Real, {
    construct(T, a) {
      return urls.has(bare(a[0])) ? new Front(a[0]) : Reflect.construct(T, a);
    },
  });
}

const Browsers = self.WebSocket; // the browser's own, also for a second start in the same page

export function install(cfg) {
  self.WebSocket = Browsers;
  relayMux(cfg); // the kernel in the page
  workerText('relay', ['web'], `(${relayMux})(${JSON.stringify(cfg)});`); // ... and in its Worker
}
