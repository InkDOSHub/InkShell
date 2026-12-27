// InkShell Wisp relay (Cloudflare Worker). MIT, own code. See README.md. R4: WebSocket needs a short token from POST /token (Turnstile).
// Wisp v1: CONNECT(1) DATA(2) CONTINUE(3) CLOSE(4); TCP only; TCP sockets from 'cloudflare:sockets'.
import { connect } from 'cloudflare:sockets';

// inkterminal.github.io: the terminal's own origin (SEC6, owner OK 26/12); the last: owner's test fork (owner OK 7/12)
const ORIGINS = [
  'https://hub.inkdos.workers.dev',
  'https://inkdoshub.github.io',
  'https://inkterminal.github.io',
  'https://vfydr2m9wk-ops.github.io',
];
const MAX_STREAMS = 64; // per WebSocket (RELAY-LIMITS 20/12: was 16; Claude Code + parallel tools opened more)
const BUFFER = 128; // DATA packets the client may have in flight per stream (the CONTINUE value)
const REFILL_EVERY = 16; // send a CONTINUE after this many completed writes
const CHUNK = 65536; // bytes per DATA message to the client
const MAX_QUEUED = 8 << 20; // bytes waiting to be written to one socket; above this the stream is closed
const CONNECT_MS = 10000;
// Public Wisp relays, only for hosts a Worker cannot reach itself (Cloudflare-hosted). Measured from a Worker (22/12):
//   anura        takes 7 of 24 new WebSockets, then carries 7 to 10 MB/s
//   mercurywork  takes 24 of 24, but carries 0.47 MB/s, and refuses streams (0x49) for about 10 s after about 100 in a few seconds
// So a stream takes anura when it is open and mercurywork otherwise.
const ANURA = 'https://anura.pro/',
  MERCURY = 'https://wisp.mercurywork.shop/';
// NET-CF (owner 26/12, "19 to 0.5 is 48x"): a new stream waits this long for anura (17-22 MB/s) before mercurywork (0.48-0.60 MB/s per
// stream, run 51947912040); as long as a public relay may take to open (FALLBACK_MS), so mercurywork only when anura errs or times out
const ANURA_WAIT_MS = 8000;
const RETRY_WAIT_MS = 500; // a stream that failed on one relay waits this long for the other one
const LEG = 0xf0; // NET-CF: our packet (not Wisp) [0xf0, stream id, leg], sent only when the page asked with ?legs=1
const LEG_DIRECT = 1,
  LEG_ANURA = 2,
  LEG_MERCURY = 3;
// NET-REGRESS (owner 26/12, iPad: 20 MB in 2-3 s, then 40 s for minutes): after 8 tries a relay was asked again only every 30 s,
// and never after 16 in a session, so a new stream in that time went straight to mercurywork for its whole life. Now:
const LINK_PER_MIN = 16; // WebSockets opened to one public relay in any rolling 60 s (owner's estimate of what anura takes, not
// measured; measured 22/12 from a Worker: anura took 7 of 24 new WebSockets, see above), never left off for the whole session
const LINK_WINDOW_MS = 60000;
const LINK_BACKOFF_MS = [300, 1000, 2000]; // after a failed open or a lost link, the next try waits this long (the last one repeats)
const SESSION_REQUESTS = 45; // outgoing requests (connect() and relay WebSockets) after which no relay WebSocket is opened: the plan
// allows 50 per session, and the page moves to a new session after 15-20 streams (NET-DROP)
const FALLBACK_WAITS = [400, 1000, 3000, 6000]; // ms before each new try of a stream; together as long as mercurywork's pause
const HOST_TRIES = 2; // the host itself does not answer: one more try, on the next relay, is enough
const FALLBACK_MS = 8000; // a public relay must open and be ready within this time
const MAX_REPLAY = 65536; // bytes kept per stream to send again on another try; a TLS hello or a request is far below this
const BAD_PORTS = new Set([25, 465, 587]);
const ALLOWED_PORTS = new Set([80, 443, 22, 9418]); // R3: http, https, ssh, git; anything else is refused
const MAX_BYTES = 2 * 1024 * 1024 * 1024; // R3: DATA bytes (both directions) per WebSocket session
const MAX_OPENS = 300; // R3: CONNECTs per minute per WebSocket session (fixed window; RELAY-LIMITS 20/12: was 60)
const OPEN_WINDOW_MS = 60000;
const TOKEN_TTL = 600; // R4: seconds a relay token from POST /token is valid (a shorter `ttl` may be asked, min 5)
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
// SEC-DNS (external audit, 26/12): blockedHost reads only the text, so a name that resolves to a private address (127.0.0.1.nip.io)
// reached connect(), and on a refusal went to a public relay, which resolved it to its own loopback. Every name is now resolved here
// first (A and AAAA over DNS-over-HTTPS, once per session) and refused when an answer is private or there is no answer.
const DOH = 'https://cloudflare-dns.com/dns-query';

// Wisp close reasons
const R_UNSPEC = 0x01,
  R_NETERR = 0x03,
  R_INVALID = 0x41,
  R_UNREACH = 0x42,
  R_TIMEOUT = 0x43,
  R_BLOCKED = 0x48,
  R_THROTTLED = 0x49;

function originOk(o) {
  if (!o) return false;
  if (ORIGINS.includes(o)) return true;
  return /^http:\/\/localhost(:\d{1,5})?$/.test(o);
}

function privateV4(a, b) {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0) ||
    a >= 224
  );
}
// SEC-DNS (second review): the name as a resolver reads it, so a lock checks what is reached: IDNA and WHATWG URL rules
// ('127。0。0。1', fullwidth digits and 'ⓛocalhost' become 127.0.0.1 and localhost; '2130706433' becomes 127.0.0.1), lowercase, no
// trailing dot. null = refuse: characters a host cannot have ('evil.com@127.0.0.1' would read as 127.0.0.1), or no valid name.
// SEC-FUZZ: a host with ':' must be one whole IPv6 literal; it comes back in the canonical short form, without brackets, so
// '127.0.0.1:80', 'localhost:22' and '[::1]:443' are refused and '0:0:0:0:0:0:0:1' becomes '::1' before the locks read it.
export function normHost(h) {
  if (!h || /[\/@#?\\%\s]/.test(h)) return null;
  if (h.includes(':')) {
    const s = h.replace(/^\[(.*)\]$/, '$1');
    try {
      return /^[0-9a-f:.]+$/i.test(s) ? new URL('http://[' + s + ']/').hostname.slice(1, -1) : null;
    } catch (e) {
      return null;
    }
  }
  try {
    return new URL('http://' + h + '/').hostname.replace(/\.$/, '') || null;
  } catch (e) {
    return null;
  }
}
// true = refuse: private/loopback/link-local/CGNAT literals, localhost and internal names, odd numeric spellings
export function blockedHost(h) {
  h = h.toLowerCase().replace(/\.$/, '');
  if (!h || h.length > 253) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.localdomain') ||
    h.endsWith('.lan')
  )
    return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const p = v4.slice(1).map(Number);
    return p.some((x) => x > 255) || privateV4(p[0], p[1]);
  }
  if (h.includes(':')) return blockedV6(normHost(h));
  // numeric-looking names that some resolvers read as an IPv4 (2130706433, 0x7f.1, 017700000001)
  if (/^[0-9a-fx.]+$/.test(h) && /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+))*$/.test(h)) return true;
  return false;
}

// SEC-FUZZ: an IPv6 literal (any spelling normHost accepts) is refused when it is unspecified, loopback, unique-local (fc00::/7),
// link-local (fe80::/10) or multicast (ff00::/8), or when it carries an IPv4 that privateV4 refuses: mapped (::ffff:a.b.c.d),
// compatible (::a.b.c.d), NAT64 (64:ff9b::/96) or 6to4 (2002::/16). null (no valid IPv6) is refused too.
function blockedV6(s) {
  if (!s) return true;
  const [l, r] = s.split('::'),
    a = l ? l.split(':') : [],
    b = r === undefined ? null : r ? r.split(':') : [];
  const w = (b === null ? a : [...a, ...Array(8 - a.length - b.length).fill('0'), ...b]).map((x) => parseInt(x, 16));
  const v4 = (hi, lo) => privateV4(hi >> 8, hi & 255) || (hi === 0 && lo <= 1); // ::, ::1 and 0.x.x.x
  if (w.slice(0, 5).every((x) => x === 0) && (w[5] === 0 || w[5] === 0xffff)) return v4(w[6], w[7]) || w[5] === 0;
  if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return v4(w[6], w[7]);
  if (w[0] === 0x2002) return v4(w[1], w[2]);
  return (w[0] & 0xfe00) === 0xfc00 || (w[0] & 0xffc0) === 0xfe80 || (w[0] & 0xff00) === 0xff00;
}

// SEC-DNS: the address to use when the name has an A or AAAA answer and every address is public (blockedHost's private, loopback,
// link-local, CGNAT and IPv6 checks; a CNAME counts by the addresses it ends at); null for a private address, no answer, or a resolver
// that does not answer (closed, not open, on doubt). The caller connects to this address, not the name: a second lookup by connect()
// or a public relay could answer differently (DNS rebinding). Plain TCP, so TLS and its SNI travel inside the stream unchanged.
export async function publicName(host) {
  const ask = async (type) => {
    const r = await fetch(`${DOH}?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
    });
    const j = await r.json();
    return j.Status === 0
      ? (j.Answer || []).filter((a) => a.type === (type === 'A' ? 1 : 28)).map((a) => String(a.data))
      : [];
  };
  try {
    const [v4, v6] = await Promise.all([ask('A'), ask('AAAA')]);
    const ips = [...v4, ...v6];
    const norm = ips.map(normHost); // SEC-FUZZ: an answer is read like a client's host ('0:0:0:0:0:0:0:1' is ::1)
    return norm.length > 0 && !norm.some((ip) => !ip || blockedHost(ip)) ? norm[0] : null;
  } catch (e) {
    return null;
  }
}

const pkt = (type, id, payload) => {
  const n = payload ? payload.length : 0,
    o = new Uint8Array(5 + n);
  o[0] = type;
  new DataView(o.buffer).setUint32(1, id, true);
  if (n) o.set(payload, 5);
  return o;
};
const cont = (id, n) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return pkt(3, id, b);
};

// R4: short relay tokens. POST /token {response: <Turnstile response>} -> siteverify(TURNSTILE_SECRET) -> {token: "exp.sig", exp}
// with sig = HMAC-SHA256(RELAY_HMAC, "wisp1:" + exp), base64url. The WebSocket upgrade needs ?t=<token>, unexpired.
const enc = new TextEncoder();
const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const unb64u = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
};
let keyFor = null,
  keyP = null;
function hmacKey(secret) {
  if (keyFor !== secret) {
    keyFor = secret;
    keyP = crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign',
      'verify',
    ]);
  }
  return keyP;
}
// 'ok' | 'missing' | 'bad' | 'expired'. crypto.subtle.verify compares in constant time.
async function checkToken(t, secret) {
  if (!t) return 'missing';
  if (!secret || t.length > 200) return 'bad';
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(t);
  if (!m) return 'bad';
  let sig;
  try {
    sig = unb64u(m[2]);
  } catch (e) {
    return 'bad';
  }
  if (sig.length !== 32) return 'bad';
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), sig, enc.encode('wisp1:' + m[1]));
  if (!ok) return 'bad';
  const now = Math.floor(Date.now() / 1000),
    exp = +m[1];
  return exp <= now ? 'expired' : exp > now + TOKEN_TTL + 60 ? 'bad' : 'ok';
}
const cors = (o) => (originOk(o) ? { 'access-control-allow-origin': o, vary: 'Origin' } : {});
const reply = (status, body, o) =>
  new Response(typeof body === 'string' ? body + '\n' : JSON.stringify(body), {
    status,
    headers: {
      'content-type': typeof body === 'string' ? 'text/plain' : 'application/json',
      'cache-control': 'no-store',
      ...cors(o),
    },
  });
async function issue(req, env) {
  const o = req.headers.get('Origin');
  if (!originOk(o)) return reply(403, 'forbidden origin', o);
  if (!env.TURNSTILE_SECRET || !env.RELAY_HMAC) return reply(503, 'relay tokens not configured', o);
  let body = {};
  try {
    const raw = await req.text();
    body = raw.length <= 4096 ? JSON.parse(raw) : {};
  } catch (e) {}
  const response = typeof body.response === 'string' ? body.response : '';
  if (!response || response.length > 2048) return reply(400, 'missing Turnstile response', o);
  const f = new FormData();
  f.append('secret', env.TURNSTILE_SECRET);
  f.append('response', response);
  const ip = req.headers.get('CF-Connecting-IP');
  if (ip) f.append('remoteip', ip);
  let v = null;
  try {
    v = await (await fetch(SITEVERIFY, { method: 'POST', body: f })).json();
  } catch (e) {}
  if (!v || v.success !== true) return reply(403, 'Turnstile check failed', o);
  const ttl = Math.max(5, Math.min(TOKEN_TTL, Math.floor(+body.ttl) || TOKEN_TTL)); // tests ask a short one to check expiry
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env.RELAY_HMAC), enc.encode('wisp1:' + exp));
  return reply(200, { token: exp + '.' + b64u(sig), exp }, o);
}

export default {
  async fetch(req, env) {
    env = env || {};
    if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      const path = new URL(req.url).pathname;
      if (path === '/token' && req.method === 'OPTIONS') {
        const o = req.headers.get('Origin');
        return new Response(null, {
          status: originOk(o) ? 204 : 403,
          headers: {
            ...cors(o),
            'access-control-allow-methods': 'POST',
            'access-control-allow-headers': 'content-type',
            'access-control-max-age': '600',
          },
        });
      }
      if (path === '/token' && req.method === 'POST') return issue(req, env);
      return new Response('InkShell Wisp relay: WebSocket only.\n', {
        status: 426,
        headers: { 'content-type': 'text/plain' },
      });
    }
    if (!originOk(req.headers.get('Origin'))) return new Response('forbidden origin\n', { status: 403 });
    const why = await checkToken(new URL(req.url).searchParams.get('t'), env.RELAY_HMAC); // R4: Origin alone can be forged (curl)
    if (why !== 'ok') return new Response('relay token ' + why + '\n', { status: 401 });
    const pair = new WebSocketPair();
    const [client, ws] = Object.values(pair);
    ws.accept();
    ws.binaryType = 'arraybuffer';
    // ONLY_HOSTS (CI test Worker `wisp-ci` only, see README): a comma list; every other host is refused after all locks
    session(
      ws,
      new URL(req.url).searchParams.get('legs') === '1',
      env.ONLY_HOSTS
        ? new Set(
            String(env.ONLY_HOSTS)
              .toLowerCase()
              .split(',')
              .map((h) => h.trim())
              .filter(Boolean),
          )
        : null,
    );
    return new Response(null, { status: 101, webSocket: client });
  },
};

function session(ws, legs, onlyHosts) {
  const streams = new Map();
  let chain = Promise.resolve(); // messages in order, even if a runtime hands us a Blob
  const send = (u8) => {
    try {
      ws.send(u8);
    } catch (e) {}
  };
  const close = (id, reason) => send(pkt(4, id, Uint8Array.of(reason)));
  const tellLeg = (id, leg) => legs && send(pkt(LEG, id, Uint8Array.of(leg))); // NET-CF: which way this stream's bytes come
  let total = 0,
    opens = 0,
    winStart = Date.now(),
    over = false; // R3: plain counters, nothing per chunk beyond an add and a compare
  const count = (n) => {
    // true = byte cap reached: every stream gets CLOSE 0x49, then the socket closes
    total += n;
    if (total <= MAX_BYTES || over) return over;
    over = true;
    for (const [sid, st] of streams) {
      st.kill();
      close(sid, R_THROTTLED);
    }
    streams.clear();
    upstream.close();
    try {
      ws.close(1000, 'byte cap');
    } catch (e) {}
    return true;
  };

  send(cont(0, BUFFER));

  ws.addEventListener('message', (ev) => {
    const d = ev.data;
    chain = chain
      .then(async () => {
        if (typeof d === 'string') return;
        const buf = d instanceof ArrayBuffer ? d : await d.arrayBuffer(); // Blob (12/11 bug) -> ArrayBuffer
        handle(new Uint8Array(buf));
      })
      .catch(() => {});
  });
  const budget = { spent: 0 }; // NET-REGRESS: outgoing requests in this session
  const upstream = publicRelays(budget);
  const unreachable = new Set(); // hosts whose connect() was refused in this session: the next stream skips it, which saves one connection
  const dnsOk = new Map(); // SEC-DNS: name -> promise of its checked address (null = refuse), once per session
  const killAll = () => {
    for (const s of streams.values()) s.kill();
    streams.clear();
    upstream.close();
  };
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
    else if (type === 4) {
      s.kill();
      streams.delete(id);
    }
  }

  function open(id, p) {
    if (id === 0 || streams.has(id) || p.length < 4) return close(id, R_INVALID);
    const now = Date.now();
    if (now - winStart >= OPEN_WINDOW_MS) {
      winStart = now;
      opens = 0;
    }
    if (over || ++opens > MAX_OPENS) return close(id, R_THROTTLED); // R3: counted before any lock, refused attempts count too
    const kind = p[0],
      port = p[1] | (p[2] << 8);
    let host;
    try {
      host = new TextDecoder('utf-8', { fatal: true }).decode(p.subarray(3));
    } catch (e) {
      return close(id, R_INVALID);
    }
    if (kind !== 1) return close(id, R_BLOCKED); // TCP only
    host = normHost(host); // SEC-DNS: every lock, DoH, connect() and a public relay get the same normalized name
    if (!host) return close(id, R_BLOCKED);
    if (!port || !ALLOWED_PORTS.has(port) || BAD_PORTS.has(port) || blockedHost(host)) return close(id, R_BLOCKED);
    if (onlyHosts && !onlyHosts.has(host.toLowerCase().replace(/\.$/, ''))) return close(id, R_BLOCKED); // CI test Worker only
    if (streams.size >= MAX_STREAMS) return close(id, R_THROTTLED);
    if (/^[\d.]+$/.test(host) || host.includes(':')) return start(id, host, port); // an IP literal: blockedHost decided

    // SEC-DNS: a name waits for its addresses; the stream keeps what the client sends meanwhile
    const held = [],
      wait = { write: (u8) => held.push(u8.slice()), kill() {} };
    streams.set(id, wait);
    let ok = dnsOk.get(host.toLowerCase());
    if (!ok) {
      budget.spent += 2;
      dnsOk.set(host.toLowerCase(), (ok = publicName(host)));
    }
    ok.then((ip) => {
      if (streams.get(id) !== wait) return; // the client closed it meanwhile
      streams.delete(id);
      if (!ip) return close(id, R_BLOCKED);
      start(id, ip, port); // the checked address, never the name again (anti-rebinding)
      const s = streams.get(id);
      if (s) for (const u8 of held) s.write(u8);
    });
  }

  function start(id, host, port) {
    // a public relay gets this host (normalized, or the checked address), never the client's own bytes: Wisp CONNECT = TCP, port LE, host
    const name = new TextEncoder().encode(host),
      p = new Uint8Array(3 + name.length);
    p.set([1, port & 255, port >> 8]);
    p.set(name, 3);
    if (unreachable.has(host)) {
      const s = { write() {}, kill() {} };
      streams.set(id, s);
      return forward(s, []);
    }
    let sock;
    budget.spent++;
    try {
      sock = connect({ hostname: host, port });
    } catch (e) {
      return close(id, R_UNREACH);
    }
    const writer = sock.writable.getWriter();
    let dead = false,
      queued = 0,
      pending = 0,
      done = 0,
      isUp = false,
      fb = false;
    const early = []; // data written before connect() answered: replayed if the stream falls back
    const s = {
      write(u8) {
        if (dead || count(u8.length)) return;
        queued += u8.length;
        pending++;
        if (!isUp && queued <= MAX_QUEUED) early.push(u8.slice());
        if (queued > MAX_QUEUED) return fail(R_THROTTLED);
        writer.write(u8.slice()).then(
          () => {
            queued -= u8.length;
            pending--;
            if (++done >= REFILL_EVERY && !dead) {
              done = 0;
              send(cont(id, Math.max(1, BUFFER - pending)));
            }
          },
          () => {
            if (isUp && !fb) fail(R_NETERR);
          },
        ); // before connect() answered, `opened` decides (fallback or fail)
      },
      kill() {
        if (dead) return;
        dead = true;
        try {
          sock.close();
        } catch (e) {}
      },
    };
    const fail = (reason) => {
      if (dead) return;
      s.kill();
      streams.delete(id);
      close(id, reason);
    };
    streams.set(id, s);

    const timer = setTimeout(() => fail(R_TIMEOUT), CONNECT_MS);
    sock.opened.then(
      () => {
        clearTimeout(timer);
        if (dead) return;
        isUp = true;
        early.length = 0;
        send(cont(id, BUFFER));
        tellLeg(id, LEG_DIRECT);
        pump(sock.readable.getReader());
      },
      (e) => {
        // e.g. a Cloudflare-hosted host: refused at once -> this stream goes through a public relay
        clearTimeout(timer);
        if (dead) return;
        fb = true;
        try {
          sock.close();
        } catch (e) {}
        if (/cannot connect to the specified address/.test(String(e && e.message))) unreachable.add(host);
        forward(s, early.splice(0));
      },
    );

    // The stream goes through a public relay. All locks (origin, host, port, TCP only, stream cap) were checked above.
    function forward(s, sent) {
      const f = fallbackStream(upstream, p.slice(), sent, {
        ready: () => send(cont(id, BUFFER)),
        refill: () => send(cont(id, BUFFER)),
        leg: (url) => tellLeg(id, url === ANURA ? LEG_ANURA : LEG_MERCURY),
        data: (body) => {
          if (count(body.length)) return;
          for (let o = 0; o < body.length; o += CHUNK) send(pkt(2, id, body.subarray(o, o + CHUNK)));
        },
        end: (reason) => {
          if (streams.get(id) === s) streams.delete(id);
          close(id, reason);
        },
      });
      s.write = (u8) => {
        if (!count(u8.length)) f.write(u8.slice());
      };
      s.kill = f.kill;
    }

    async function pump(reader) {
      try {
        for (;;) {
          const { value, done: eof } = await reader.read();
          if (eof || dead) break;
          if (count(value.length)) break;
          for (let o = 0; o < value.length; o += CHUNK) send(pkt(2, id, value.subarray(o, o + CHUNK)));
        }
        if (!dead) {
          dead = true;
          streams.delete(id);
          close(id, 0x02);
        } // 0x02 = voluntary end
        try {
          sock.close();
        } catch (e) {}
      } catch (e) {
        fail(R_NETERR);
      }
    }
  }
}

// One WebSocket per public relay for a whole relay session, opened when a stream needs it and shared by all the others.
// `budget.spent` counts the session's outgoing requests (connect() calls and these WebSockets).
function publicRelays(budget = { spent: 0 }) {
  const relays = {};
  for (const url of [ANURA, MERCURY])
    relays[url] = { link: null, opening: null, opened: [], fails: 0, last: 0, timer: 0 };
  let over = false;

  // the earliest time a new WebSocket to this relay may be opened: a backoff after a failure, and LINK_PER_MIN in any 60 s
  function nextTry(r) {
    const now = Date.now();
    while (r.opened.length && now - r.opened[0] >= LINK_WINDOW_MS) r.opened.shift();
    let at = r.fails ? r.last + LINK_BACKOFF_MS[Math.min(r.fails, LINK_BACKOFF_MS.length) - 1] : now;
    if (r.opened.length >= LINK_PER_MIN) at = Math.max(at, r.opened[0] + LINK_WINDOW_MS);
    return Math.max(at, now);
  }
  function open(url) {
    const r = relays[url];
    r.opened.push(Date.now());
    r.last = Date.now();
    budget.spent++;
    r.opening = openLink(url, () => {
      r.link = null;
      r.fails++;
      r.last = Date.now();
    }).then(
      (link) => {
        r.opening = null;
        if (over) {
          link.close();
          return null;
        }
        r.fails = 0;
        r.link = link;
        return link;
      },
      () => {
        r.opening = null;
        r.fails++;
        r.last = Date.now();
        return null;
      },
    );
    return r.opening;
  }
  // -> promise of a link, or of null when it cannot be had within `wait` ms (a try due later is waited for)
  function want(url, wait) {
    const r = relays[url];
    if (r.link) return Promise.resolve(r.link);
    if (r.opening) return r.opening;
    if (over || budget.spent >= SESSION_REQUESTS) return Promise.resolve(null);
    const delay = nextTry(r) - Date.now();
    if (delay <= 0) return open(url);
    if (delay > wait) return Promise.resolve(null);
    r.opening = new Promise((resolve) => {
      r.timer = setTimeout(() => {
        r.opening = null;
        resolve(over || budget.spent >= SESSION_REQUESTS ? null : want(url, 0));
      }, delay);
    });
    return r.opening;
  }
  return {
    // `not` = the relay that just failed this stream: the other one comes first. NET-CF: a stream stays on the relay it starts on,
    // and mercurywork carries 0.5-0.6 MB/s per stream, so a new stream waits up to ANURA_WAIT_MS for anura even when mercurywork is
    // already open (that shortcut put whole downloads on 0.5 MB/s), also for a try that is not due yet (NET-REGRESS); mercurywork
    // opens meanwhile, ready if anura fails.
    async pick(not) {
      const [first, second] = not === ANURA ? [MERCURY, ANURA] : [ANURA, MERCURY];
      if (relays[first].link) return relays[first].link;
      const wait = not ? RETRY_WAIT_MS : ANURA_WAIT_MS;
      const a = want(first, wait),
        b = want(second, 0);
      const quick = await within(wait, a).catch(() => null);
      return quick || (await b) || a;
    },
    close() {
      over = true;
      for (const r of Object.values(relays)) {
        clearTimeout(r.timer);
        if (r.link) r.link.close();
      }
    },
  };
}

// Opens a WebSocket to a public relay; this Worker is its Wisp client. Resolves when the relay says how much it takes (CONTINUE
// on stream 0). `gone` is called once when the link can no longer be used.
async function openLink(url, gone) {
  // the terminal's own origin (SEC6); measured 26/12: anura and mercurywork accept it (they accepted any Origin, even evil.example)
  const asked = fetch(url, { headers: { Upgrade: 'websocket', Origin: 'https://inkterminal.github.io' } });
  let r;
  try {
    r = await within(FALLBACK_MS, asked);
  } catch (e) {
    asked.then(
      (late) => {
        if (late.webSocket) {
          late.webSocket.accept();
          late.webSocket.close();
        }
      },
      () => {},
    ); // nobody waits for it any more
    throw e;
  }
  const out = r.webSocket;
  if (!out) throw new Error('refused: HTTP ' + r.status);
  out.accept();
  out.binaryType = 'arraybuffer';
  const users = new Map(); // stream id on this link -> { credit, data, end }
  let nextId = 1,
    window = 0,
    open = true,
    isReady;
  const ready = new Promise((resolve) => {
    isReady = resolve;
  });
  const put = (u8) => {
    try {
      out.send(u8);
    } catch (e) {
      lost();
    }
  };
  function lost() {
    if (!open) return;
    open = false;
    gone();
    try {
      out.close();
    } catch (e) {}
    isReady();
    for (const u of [...users.values()]) u.end(R_NETERR);
    users.clear();
  }
  function handle(m) {
    if (m.length < 5) return;
    const sid = new DataView(m.buffer, m.byteOffset, m.byteLength).getUint32(1, true);
    const u = users.get(sid);
    if (m[0] === 3 && m.length >= 9) {
      const n = new DataView(m.buffer, m.byteOffset, m.byteLength).getUint32(5, true);
      if (sid === 0) {
        window = n;
        isReady();
      } else if (u) u.credit(n);
    } else if (u && m[0] === 2) u.data(m.subarray(5));
    else if (u && m[0] === 4) {
      users.delete(sid);
      u.end(m[5] || R_NETERR);
    }
  }
  let chain = Promise.resolve(); // in order, even if a message comes as a Blob
  out.addEventListener('message', (ev) => {
    chain = chain
      .then(async () => {
        if (typeof ev.data === 'string') return;
        handle(new Uint8Array(ev.data instanceof ArrayBuffer ? ev.data : await ev.data.arrayBuffer()));
      })
      .catch(() => {});
  });
  out.addEventListener('close', () => {
    chain = chain.then(lost);
  }); // after the messages that came before it
  out.addEventListener('error', lost);
  try {
    await within(FALLBACK_MS, ready);
  } catch (e) {
    lost();
    throw e;
  }
  if (!open) throw new Error('closed before it was ready');
  return {
    url,
    add(connectBody, user) {
      const sid = nextId++;
      users.set(sid, user);
      put(pkt(1, sid, connectBody));
      user.credit(window);
      return {
        send: (u8) => put(pkt(2, sid, u8)),
        drop: () => {
          if (users.delete(sid)) put(pkt(4, sid, Uint8Array.of(0x02)));
        },
      };
    },
    close: lost,
  };
}

function within(ms, promise) {
  let timer;
  const late = new Promise((_, no) => {
    timer = setTimeout(() => no(new Error('timeout')), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// One stream over a public relay. Until the server's first byte it can start again through the other relay: everything the
// client sent is kept until then. After that byte, or when a second sending could do harm, it is never sent again.
function fallbackStream(relays, connectBody, sent, client) {
  const port = connectBody[1] | (connectBody[2] << 8);
  const waiting = sent; // not sent yet
  let kept = []; // sent, may be needed again; null = no new try any more
  let keptBytes = 0,
    waitingBytes = sent.reduce((n, u) => n + u.length, 0);
  let turn = 0,
    hostFailed = 0,
    failed = null,
    credit = 0,
    link = null,
    over = false,
    told = false,
    forwarded = 0;

  const end = (reason) => {
    if (over) return;
    over = true;
    if (link) link.drop();
    client.end(reason);
  };
  function flush() {
    while (link && credit > 0 && waiting.length) {
      const u8 = waiting.shift();
      waitingBytes -= u8.length;
      credit--;
      if (kept) {
        // plain HTTP: only a GET or HEAD may reach the server twice
        const harmless =
          port !== 80 || kept.length > 0 || /^(GET|HEAD) /.test(String.fromCharCode(...u8.subarray(0, 5)));
        keptBytes += u8.length;
        if (harmless && keptBytes <= MAX_REPLAY) kept.push(u8);
        else kept = null;
      }
      link.send(u8);
      if (++forwarded >= REFILL_EVERY) {
        forwarded = 0;
        client.refill();
      }
    }
  }
  function again(reason, relayFailed) {
    link = null;
    if (over) return;
    if (!relayFailed && reason !== R_THROTTLED) hostFailed++;
    if (!kept || turn >= FALLBACK_WAITS.length || hostFailed >= HOST_TRIES) return end(reason);
    waiting.unshift(...kept);
    waitingBytes += keptBytes;
    kept = [];
    keptBytes = 0;
    setTimeout(start, FALLBACK_WAITS[turn++]);
  }
  async function start() {
    if (over) return;
    const l = await relays.pick(failed);
    if (over) return;
    if (!l) return again(R_UNREACH, true);
    credit = 0;
    let ended = false; // the link can die while the stream is added
    let heard = false;
    const added = l.add(connectBody, {
      credit: (n) => {
        credit = n;
        flush();
      },
      data: (body) => {
        if (!heard) {
          heard = true; // the first byte through this link: the stream stays on it now
          client.leg(l.url);
        }
        kept = null;
        if (!over) client.data(body);
      },
      end: (reason) => {
        ended = true;
        failed = l.url;
        again(reason);
      },
    });
    if (ended) return;
    link = added;
    if (!told) {
      told = true;
      client.ready();
    }
    flush();
  }
  start();
  return {
    write(u8) {
      if (over) return;
      waitingBytes += u8.length;
      if (waitingBytes > MAX_QUEUED) return end(R_THROTTLED);
      waiting.push(u8);
      flush();
    },
    kill() {
      if (over) return;
      over = true;
      if (link) link.drop();
    },
  };
}
