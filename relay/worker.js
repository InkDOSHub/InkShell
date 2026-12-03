// InkShell Wisp relay (Cloudflare Worker). MIT, own code. See README.md.
// Wisp v1: CONNECT(1) DATA(2) CONTINUE(3) CLOSE(4); TCP only; TCP sockets from 'cloudflare:sockets'.
import { connect } from 'cloudflare:sockets';

const ORIGINS = ['https://hub.inkdos.workers.dev', 'https://inkdoshub.github.io'];
const MAX_STREAMS = 16;       // per WebSocket
const BUFFER = 128;           // DATA packets the client may have in flight per stream (the CONTINUE value)
const REFILL_EVERY = 16;      // send a CONTINUE after this many completed writes
const CHUNK = 65536;          // bytes per DATA message to the client
const MAX_QUEUED = 8 << 20;   // bytes waiting to be written to one socket; above this the stream is closed
const CONNECT_MS = 10000;
const FALLBACK = 'https://anura.pro/'; // public Wisp relay, only for hosts a Worker cannot reach itself (Cloudflare-hosted)
const FALLBACK_MS = 8000;     // anura must open and accept the stream within this time
const BAD_PORTS = new Set([25, 465, 587]);
const ALLOWED_PORTS = new Set([80, 443, 22, 9418]); // R3: http, https, ssh, git; anything else is refused
const MAX_BYTES = 2 * 1024 * 1024 * 1024; // R3: DATA bytes (both directions) per WebSocket session
const MAX_OPENS = 60;         // R3: CONNECTs per minute per WebSocket session (fixed window)
const OPEN_WINDOW_MS = 60000;

// Wisp close reasons
const R_UNSPEC = 0x01, R_NETERR = 0x03, R_INVALID = 0x41, R_UNREACH = 0x42, R_TIMEOUT = 0x43, R_BLOCKED = 0x48, R_THROTTLED = 0x49;

function originOk(o) {
  if (!o) return false;
  if (ORIGINS.includes(o)) return true;
  return /^http:\/\/localhost(:\d{1,5})?$/.test(o);
}

function privateV4(a, b) {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || a >= 224;
}
// true = refuse: private/loopback/link-local/CGNAT literals, localhost and internal names, odd numeric spellings
export function blockedHost(h) {
  h = h.toLowerCase().replace(/\.$/, '');
  if (!h || h.length > 253) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localdomain') || h.endsWith('.lan')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) { const p = v4.slice(1).map(Number); return p.some((x) => x > 255) || privateV4(p[0], p[1]); }
  if (h.includes(':')) { // IPv6 literal
    const s = h.replace(/^\[|\]$/g, '');
    if (s === '::' || s === '::1') return true;
    const m = /^::ffff:(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
    if (m) return privateV4(+m[1], +m[2]);
    if (/^::ffff:[0-9a-f]+:[0-9a-f]+$/.test(s) || /^::[0-9a-f.:]*$/.test(s)) return true; // mapped or compatible hex forms: refuse
    return /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s);
  }
  // numeric-looking names that some resolvers read as an IPv4 (2130706433, 0x7f.1, 017700000001)
  if (/^[0-9a-fx.]+$/.test(h) && /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+))*$/.test(h)) return true;
  return false;
}

const pkt = (type, id, payload) => {
  const n = payload ? payload.length : 0, o = new Uint8Array(5 + n);
  o[0] = type; new DataView(o.buffer).setUint32(1, id, true);
  if (n) o.set(payload, 5);
  return o;
};
const cont = (id, n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return pkt(3, id, b); };

export default {
  async fetch(req) {
    if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('InkShell Wisp relay: WebSocket only.\n', { status: 426, headers: { 'content-type': 'text/plain' } });
    }
    if (!originOk(req.headers.get('Origin'))) return new Response('forbidden origin\n', { status: 403 });
    const pair = new WebSocketPair();
    const [client, ws] = Object.values(pair);
    ws.accept();
    ws.binaryType = 'arraybuffer';
    session(ws);
    return new Response(null, { status: 101, webSocket: client });
  },
};

function session(ws) {
  const streams = new Map();
  let chain = Promise.resolve(); // messages in order, even if a runtime hands us a Blob
  const send = (u8) => { try { ws.send(u8); } catch (e) {} };
  const close = (id, reason) => send(pkt(4, id, Uint8Array.of(reason)));
  let total = 0, opens = 0, winStart = Date.now(), over = false; // R3: plain counters, nothing per chunk beyond an add and a compare
  const count = (n) => { // true = byte cap reached: every stream gets CLOSE 0x49, then the socket closes
    total += n;
    if (total <= MAX_BYTES || over) return over;
    over = true;
    for (const [sid, st] of streams) { st.kill(); close(sid, R_THROTTLED); }
    streams.clear();
    try { ws.close(1000, 'byte cap'); } catch (e) {}
    return true;
  };

  send(cont(0, BUFFER));

  ws.addEventListener('message', (ev) => {
    const d = ev.data;
    chain = chain.then(async () => {
      if (typeof d === 'string') return;
      const buf = d instanceof ArrayBuffer ? d : await d.arrayBuffer(); // Blob (12/11 bug) -> ArrayBuffer
      handle(new Uint8Array(buf));
    }).catch(() => {});
  });
  const killAll = () => { for (const s of streams.values()) s.kill(); streams.clear(); };
  ws.addEventListener('close', killAll);
  ws.addEventListener('error', killAll);

  function handle(m) {
    if (m.length < 5) return;
    const id = new DataView(m.buffer, m.byteOffset, m.byteLength).getUint32(1, true);
    const type = m[0];
    if (type === 1) return open(id, m.subarray(5));
    const s = streams.get(id);
    if (!s) return;
    if (type === 2) s.write(m.subarray(5));
    else if (type === 4) { s.kill(); streams.delete(id); }
  }

  function open(id, p) {
    if (id === 0 || streams.has(id) || p.length < 4) return close(id, R_INVALID);
    const now = Date.now();
    if (now - winStart >= OPEN_WINDOW_MS) { winStart = now; opens = 0; }
    if (over || ++opens > MAX_OPENS) return close(id, R_THROTTLED); // R3: counted before any lock, refused attempts count too
    const kind = p[0], port = p[1] | (p[2] << 8);
    let host;
    try { host = new TextDecoder('utf-8', { fatal: true }).decode(p.subarray(3)); } catch (e) { return close(id, R_INVALID); }
    if (kind !== 1) return close(id, R_BLOCKED);               // TCP only
    if (!port || !ALLOWED_PORTS.has(port) || BAD_PORTS.has(port) || blockedHost(host)) return close(id, R_BLOCKED);
    if (streams.size >= MAX_STREAMS) return close(id, R_THROTTLED);

    let sock;
    try { sock = connect({ hostname: host, port }); } catch (e) { return close(id, R_UNREACH); }
    const writer = sock.writable.getWriter();
    let dead = false, queued = 0, pending = 0, done = 0, isUp = false, fb = false;
    const early = []; // data written before connect() answered: replayed if the stream falls back
    const s = {
      write(u8) {
        if (dead || count(u8.length)) return;
        queued += u8.length; pending++;
        if (!isUp && queued <= MAX_QUEUED) early.push(u8.slice());
        if (queued > MAX_QUEUED) return fail(R_THROTTLED);
        writer.write(u8.slice()).then(() => {
          queued -= u8.length; pending--;
          if (++done >= REFILL_EVERY && !dead) { done = 0; send(cont(id, Math.max(1, BUFFER - pending))); }
        }, () => { if (isUp && !fb) fail(R_NETERR); }); // before connect() answered, `opened` decides (fallback or fail)
      },
      kill() { if (dead) return; dead = true; try { sock.close(); } catch (e) {} },
    };
    const fail = (reason) => { if (dead) return; s.kill(); streams.delete(id); close(id, reason); };
    streams.set(id, s);

    const timer = setTimeout(() => fail(R_TIMEOUT), CONNECT_MS);
    sock.opened.then(() => {
      clearTimeout(timer);
      if (dead) return;
      isUp = true; early.length = 0;
      send(cont(id, BUFFER));
      pump(sock.readable.getReader());
    }, () => { // e.g. a Cloudflare-hosted host: refused at once -> this one stream goes through the public relay
      clearTimeout(timer);
      if (dead) return;
      fb = true;
      try { sock.close(); } catch (e) {}
      viaFallback();
    });

    // Fallback: one outbound WebSocket to anura per stream; this Worker is the Wisp client for stream 1 there.
    // All locks (origin, host, port, TCP only, stream cap) were checked above, before connect() was tried.
    function viaFallback() {
      const queue = early.splice(0); let qbytes = queue.reduce((n, q) => n + q.length, 0), up = false, forwarded = 0, ended = false, out = null, ftimer = null;
      const finish = (reason) => { // anura side is gone or failed: close our stream once
        if (ended) return; ended = true; clearTimeout(ftimer); dead = true;
        try { out && out.close(); } catch (e) {}
        if (streams.get(id) === s) streams.delete(id);
        close(id, reason);
      };
      s.write = (u8) => {
        if (ended || count(u8.length)) return;
        if (!up) { qbytes += u8.length; if (qbytes > MAX_QUEUED) return finish(R_THROTTLED); queue.push(u8.slice()); return; }
        try { out.send(pkt(2, 1, u8)); } catch (e) { return finish(R_NETERR); }
        if (++forwarded >= REFILL_EVERY) { forwarded = 0; send(cont(id, BUFFER)); }
      };
      s.kill = () => { if (ended) return; ended = true; clearTimeout(ftimer); dead = true; try { out && out.close(); } catch (e) {} };
      dead = false; // s.write/kill are ours now
      ftimer = setTimeout(() => finish(R_TIMEOUT), FALLBACK_MS);
      const hb = new Uint8Array(3 + new TextEncoder().encode(host).length);
      hb[0] = 1; hb[1] = port & 255; hb[2] = port >> 8; hb.set(new TextEncoder().encode(host), 3);
      fetch(FALLBACK, { headers: { Upgrade: 'websocket', Origin: 'https://inkdoshub.github.io' } }).then((r) => {
        out = r.webSocket;
        if (!out) return finish(R_UNREACH);
        out.accept(); out.binaryType = 'arraybuffer';
        out.send(pkt(1, 1, hb));
        let chain2 = Promise.resolve();
        out.addEventListener('message', (ev) => {
          chain2 = chain2.then(async () => {
            const d = ev.data; if (typeof d === 'string' || ended) return;
            const m = new Uint8Array(d instanceof ArrayBuffer ? d : await d.arrayBuffer());
            if (m.length < 5) return;
            const sid = new DataView(m.buffer, m.byteOffset, m.byteLength).getUint32(1, true);
            if (m[0] === 3 && sid === 0 && !up) { // anura is ready (its stream-0 CONTINUE); the CONNECT is already sent, a failure comes back as CLOSE
              up = true; clearTimeout(ftimer); send(cont(id, BUFFER));
              for (const q of queue) out.send(pkt(2, 1, q));
              queue.length = 0;
            } else if (m[0] === 2 && sid === 1) {
              const body = m.subarray(5);
              if (count(body.length)) return;
              for (let o = 0; o < body.length; o += CHUNK) send(pkt(2, id, body.subarray(o, o + CHUNK)));
            } else if (m[0] === 4 && sid === 1) finish(m[5] === 0x02 ? 0x02 : (m[5] || R_NETERR));
          }).catch(() => {});
        });
        out.addEventListener('close', () => finish(up ? 0x02 : R_UNREACH));
        out.addEventListener('error', () => finish(R_NETERR));
      }, () => finish(R_UNREACH));
    }

    async function pump(reader) {
      try {
        for (;;) {
          const { value, done: eof } = await reader.read();
          if (eof || dead) break;
          if (count(value.length)) break;
          for (let o = 0; o < value.length; o += CHUNK) send(pkt(2, id, value.subarray(o, o + CHUNK)));
        }
        if (!dead) { dead = true; streams.delete(id); close(id, 0x02); } // 0x02 = voluntary end
        try { sock.close(); } catch (e) {}
      } catch (e) { fail(R_NETERR); }
    }
  }
}
