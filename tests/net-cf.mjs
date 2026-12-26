// Item NET-CF (owner 26/12: the network is often ~500 KB/s), measure only. The owner's iPad over the bridge saw a 20 MB download
// from a Cloudflare-hosted host take 2.9 s or 41 s (0.49 MB/s) at random, while a Fastly host was steady (~16 MB/s).
// Hypothesis: our Worker cannot connect() to Cloudflare-hosted hosts, so such a stream goes through a public relay inside the
// Worker (relay/README.md Fallback): anura (7-10 MB/s, but it takes few new WebSockets from a Worker) or mercurywork (0.47 MB/s).
// One stream per row, the legs interleaved, a fresh WebSocket session each time:
//   P-anura  runner -> anura directly, HTTPS 20 MB from speed.cloudflare.com (what the page would do by itself)
//   P-merc   runner -> mercurywork directly, the same file
//   W-direct our CI Worker (wisp-ci) -> dl-cdn.alpinelinux.org (Fastly, the Worker's own connect()), HTTP, ~25 MB apk
//   W-cf     our CI Worker -> www.cloudflare.com (Cloudflare-hosted: the Worker's public-relay fallback), HTTPS home page;
//            asks ?legs=1, so a Worker with NET-CF says which public relay served it
//   W-cf-big our CI Worker -> speed.cloudflare.com, the same 20 MB (needs speed.cloudflare.com in wisp-ci's ONLY_HOSTS)
// usage: node tests/net-cf.mjs   (REPS=5, CAP=90 seconds per row)
import WebSocket from 'ws';
import tls from 'node:tls';
import fs from 'node:fs';
import { Duplex } from 'node:stream';
import { execSync } from 'node:child_process';

const REPS = +process.env.REPS || 5,
  CAP = +process.env.CAP || 90;
const CI_RELAY = process.env.CI_RELAY || 'wss://wisp-ci.feitores-varanda-0a.workers.dev/';
const ANURA = 'wss://anura.pro/',
  MERCURY = 'wss://wisp.mercurywork.shop/v86/';
const ORIGIN = 'https://inkdoshub.github.io';
const DUMMY = 'XXXX.DUMMY.TOKEN.XXXX'; // Cloudflare's documented always-pass Turnstile test response (wisp-ci only)
const CF_BYTES = 20000000;

async function ciUrl() {
  const r = await fetch(CI_RELAY.replace(/^wss:/, 'https:') + 'token', {
    method: 'POST',
    headers: { Origin: 'http://localhost', 'content-type': 'text/plain' },
    body: JSON.stringify({ response: DUMMY }),
  });
  if (!r.ok) throw new Error('wisp-ci /token HTTP ' + r.status);
  return CI_RELAY + '?t=' + (await r.json()).token;
}

const packet = (type, id, body) => {
  const b = Buffer.alloc(5 + body.length);
  b[0] = type;
  b.writeUInt32LE(id, 1);
  body.copy(b, 5);
  return b;
};
const connectBody = (host, port) => {
  const h = Buffer.from(host),
    c = Buffer.alloc(3 + h.length);
  c[0] = 1; // TCP
  c.writeUInt16LE(port, 1);
  h.copy(c, 3);
  return c;
};

// One Wisp session with one stream: GET `path` from host:port (TLS when `secure`), count body bytes.
// -> { open: ms to the relay's CONTINUE, ttfb: ms request -> first body byte, ms: request -> last byte, bytes, err }
function fetchVia(relay, host, port, secure, path, want, origin) {
  return new Promise((resolve) => {
    const t00 = performance.now();
    let ws,
      done = false,
      tReq = 0,
      tFirst = 0,
      tLast = 0,
      bytes = 0,
      open = 0,
      hdr = Buffer.alloc(0),
      status = '',
      leg = 0,
      link = null;
    const fin = (err) => {
      if (done) return;
      done = true;
      clearTimeout(tm);
      try {
        ws.terminate();
      } catch (e) {}
      resolve({
        open,
        ttfb: tFirst ? tFirst - tReq : null,
        ms: tLast ? tLast - tReq : null,
        bytes,
        status,
        err,
        leg,
        wall: performance.now() - t00,
      });
    };
    const tm = setTimeout(() => fin('cap ' + CAP + ' s'), CAP * 1000);
    const body = (chunk) => {
      if (hdr !== null) {
        hdr = Buffer.concat([hdr, chunk]);
        const i = hdr.indexOf('\r\n\r\n');
        if (i < 0) return;
        status = hdr.subarray(0, hdr.indexOf('\r\n')).toString('latin1');
        chunk = hdr.subarray(i + 4);
        hdr = null;
      }
      if (!chunk.length) return;
      const t = performance.now();
      if (!tFirst) tFirst = t;
      tLast = t;
      bytes += chunk.length;
      if (want && bytes >= want) fin(null);
    };
    const request = Buffer.from(
      `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: net-cf-test\r\nConnection: close\r\n\r\n`,
    );
    ws = new WebSocket(relay, { headers: { Origin: origin } });
    ws.on('unexpected-response', (_q, r) => fin('HTTP ' + r.statusCode));
    ws.on('error', (e) => fin(String(e.message).slice(0, 80)));
    ws.on('close', () => fin(bytes ? (want && bytes < want ? 'closed early' : null) : 'closed'));
    let pipe = null; // the Duplex the TLS socket reads from
    ws.on('message', (data) => {
      const m = Buffer.from(data),
        id = m.readUInt32LE(1);
      if (m[0] === 3 && id === 0 && !open) {
        open = performance.now() - t00;
        ws.send(packet(1, 1, connectBody(host, port)));
        const send = (b) => ws.send(packet(2, 1, b));
        tReq = performance.now();
        if (!secure) return send(request);
        pipe = new Duplex({
          read() {},
          write(chunk, _e, cb) {
            send(Buffer.from(chunk));
            cb();
          },
        });
        link = tls.connect({ socket: pipe, servername: host, ALPNProtocols: ['http/1.1'] });
        link.on('secureConnect', () => {
          tReq = performance.now();
          link.write(request);
        });
        link.on('data', body);
        link.on('error', (e) => fin('tls: ' + String(e.message).slice(0, 60)));
        link.on('end', () => fin(want && bytes < want ? 'ended early' : null));
      } else if (m[0] === 0xf0 && id === 1) {
        leg = m[5]; // our relay with ?legs=1 (relay/worker.js LEG): 1 direct, 2 anura, 3 mercurywork
      } else if (m[0] === 2 && id === 1) {
        if (pipe) pipe.push(m.subarray(5));
        else body(m.subarray(5));
      } else if (m[0] === 4 && id === 1) {
        if (!bytes) fin('CLOSE 0x' + m[5].toString(16));
        else fin(want && bytes < want ? 'CLOSE 0x' + m[5].toString(16) + ' early' : null);
      }
    });
  });
}

const apk = (() => {
  // the same ~25 MB Alpine apk as N3 and r1-relay: the biggest in main/x86_64 below 30 MB
  const idx = execSync(
    'curl -sS -m 60 http://dl-cdn.alpinelinux.org/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz | tar xzO APKINDEX',
    {
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    },
  );
  let best = null;
  for (const b of idx.split('\n\n')) {
    const P = /^P:(.*)$/m.exec(b),
      V = /^V:(.*)$/m.exec(b),
      S = /^S:(\d+)$/m.exec(b);
    if (P && V && S && +S[1] < 30e6 && (!best || +S[1] > best.size))
      best = { name: `${P[1]}-${V[1]}.apk`, size: +S[1] };
  }
  return best;
})();

const LEGS = [
  {
    name: 'P-anura',
    relay: async () => ANURA,
    host: 'speed.cloudflare.com',
    port: 443,
    tls: true,
    path: '/__down?bytes=' + CF_BYTES,
    want: CF_BYTES,
    origin: ORIGIN,
  },
  {
    name: 'P-merc',
    relay: async () => MERCURY,
    host: 'speed.cloudflare.com',
    port: 443,
    tls: true,
    path: '/__down?bytes=' + CF_BYTES,
    want: CF_BYTES,
    origin: ORIGIN,
  },
  {
    name: 'W-direct',
    relay: ciUrl,
    host: 'dl-cdn.alpinelinux.org',
    port: 80,
    tls: false,
    path: '/alpine/latest-stable/main/x86_64/' + apk.name,
    want: apk.size,
    origin: 'http://localhost',
  },
  {
    name: 'W-cf',
    relay: async () => (await ciUrl()) + '&legs=1',
    host: 'www.cloudflare.com',
    port: 443,
    tls: true,
    path: '/',
    want: 0,
    origin: 'http://localhost',
  },
  {
    // the same 20 MB as P-anura, through our Worker's fallback; refused (CLOSE 0x48) until wisp-ci's ONLY_HOSTS lists speed.cloudflare.com
    name: 'W-cf-big',
    relay: async () => (await ciUrl()) + '&legs=1',
    host: 'speed.cloudflare.com',
    port: 443,
    tls: true,
    path: '/__down?bytes=' + CF_BYTES,
    want: CF_BYTES,
    origin: 'http://localhost',
  },
];
const LEGS_NAME = ['-', 'direct', 'anura', 'mercurywork'];
// NET-CF (owner 26/12): of the streams that went to a public relay, the share on anura; 90% or more wanted while anura is up
const anuraShare = (rs) => {
  const pub = rs.filter((r) => r.leg === 2 || r.leg === 3);
  const on = pub.filter((r) => r.leg === 2).length;
  return pub.length
    ? `on anura ${on} of ${pub.length} (${Math.round((100 * on) / pub.length)}%, 90% or more wanted)`
    : 'on anura: no leg told';
};
const rows = Object.fromEntries(LEGS.map((l) => [l.name, []]));
const mbs = (r) => (r.bytes && r.ms > 0 ? r.bytes / 1048576 / (r.ms / 1000) : 0);
const f = (x, d = 2) => (x == null ? '-' : x.toFixed(d));
console.log(`apk ${apk.name} ${apk.size} B; ${REPS} reps, legs interleaved, cap ${CAP} s per row`);
for (let i = 0; i < REPS; i++)
  for (const l of LEGS) {
    let r;
    try {
      r = await fetchVia(await l.relay(), l.host, l.port, l.tls, l.path, l.want, l.origin);
    } catch (e) {
      r = { err: String(e.message).slice(0, 80), bytes: 0 };
    }
    rows[l.name].push(r);
    console.log(
      `${l.name} #${i + 1}: ${r.err ? 'ERR ' + r.err + ' ' : ''}${r.bytes} B, ${f(mbs(r))} MB/s,`,
      `relay open ${f(r.open, 0)} ms, first byte ${f(r.ttfb, 0)} ms, ${r.status || ''}${r.leg ? ', leg ' + LEGS_NAME[r.leg] : ''}`,
    );
    await new Promise((ok) => setTimeout(ok, 1000));
  }
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const lines = [
  '=== SUMMARY ===',
  `NET-CF (measure only), ${REPS} reps each, one stream per row; MB/s bigger is better, ms smaller is better`,
];
let good = 0,
  all = 0;
for (const l of LEGS) {
  const rs = rows[l.name],
    ok = rs.filter((r) => !r.err && r.bytes > 0);
  all += rs.length;
  good += ok.length;
  const speeds = ok.map(mbs);
  lines.push(
    `${ok.length === rs.length ? 'OK  ' : 'INFO'} ${l.name} (${l.host}): ${ok.length}/${rs.length} done;` +
      ` MB/s ${speeds.map((x) => f(x)).join(' / ')} (median ${f(med(speeds))}); below 1 MB/s: ${speeds.filter((x) => x < 1).length};` +
      ` first byte ms median ${f(med(ok.map((r) => r.ttfb)), 0)}; bytes ${ok.map((r) => r.bytes).join('/')}` +
      (l.name.startsWith('W-cf')
        ? `; leg ${rs.map((r) => LEGS_NAME[r.leg || 0]).join('/')} (- = the deployed Worker does not tell yet); ${anuraShare(rs)}`
        : '') +
      (ok.length < rs.length
        ? '; errors: ' +
          rs
            .filter((r) => r.err)
            .map((r) => r.err)
            .join(', ')
        : ''),
  );
}
lines.push(`RESULT OK measured ${good}/${all} rows`);
const sum = lines.join('\n');
console.log('\n' + sum);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + sum + '\n```\n');
process.exit(0);
