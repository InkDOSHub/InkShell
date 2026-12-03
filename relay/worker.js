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
const BAD_PORTS = new Set([25, 465, 587]);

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
    const kind = p[0], port = p[1] | (p[2] << 8);
    let host;
    try { host = new TextDecoder('utf-8', { fatal: true }).decode(p.subarray(3)); } catch (e) { return close(id, R_INVALID); }
    if (kind !== 1) return close(id, R_BLOCKED);               // TCP only
    if (!port || BAD_PORTS.has(port) || blockedHost(host)) return close(id, R_BLOCKED);
    if (streams.size >= MAX_STREAMS) return close(id, R_THROTTLED);

    let sock;
    try { sock = connect({ hostname: host, port }); } catch (e) { return close(id, R_UNREACH); }
    const writer = sock.writable.getWriter();
    let dead = false, queued = 0, pending = 0, done = 0;
    const s = {
      write(u8) {
        if (dead) return;
        queued += u8.length; pending++;
        if (queued > MAX_QUEUED) return fail(R_THROTTLED);
        writer.write(u8.slice()).then(() => {
          queued -= u8.length; pending--;
          if (++done >= REFILL_EVERY && !dead) { done = 0; send(cont(id, Math.max(1, BUFFER - pending))); }
        }, () => fail(R_NETERR));
      },
      kill() { if (dead) return; dead = true; try { sock.close(); } catch (e) {} },
    };
    const fail = (reason) => { if (dead) return; s.kill(); streams.delete(id); close(id, reason); };
    streams.set(id, s);

    const timer = setTimeout(() => fail(R_TIMEOUT), CONNECT_MS);
    sock.opened.then(() => {
      clearTimeout(timer);
      if (dead) return;
      send(cont(id, BUFFER));
      pump(sock.readable.getReader());
    }, () => { clearTimeout(timer); fail(R_UNREACH); }); // e.g. a Cloudflare-hosted host: refused at once

    async function pump(reader) {
      try {
        for (;;) {
          const { value, done: eof } = await reader.read();
          if (eof || dead) break;
          for (let o = 0; o < value.length; o += CHUNK) send(pkt(2, id, value.subarray(o, o + CHUNK)));
        }
        if (!dead) { dead = true; streams.delete(id); close(id, 0x02); } // 0x02 = voluntary end
        try { sock.close(); } catch (e) {}
      } catch (e) { fail(R_NETERR); }
    }
  }
}
