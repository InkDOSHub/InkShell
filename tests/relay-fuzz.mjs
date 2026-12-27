// SEC-FUZZ: a deterministic fuzz of relay/worker.js (fixed seed, no network, under 60 s). Two parts:
// 1. hosts: random spellings of private and public addresses and names (IPv4 forms, IPv6 forms, IDNA dots, fullwidth digits,
//    Unicode, userinfo, ports) through normHost + blockedHost; a host whose real target is private must be refused.
// 2. frames: random Wisp frames (truncated, oversized, every type, CONNECT with hostile hosts and ports, invalid UTF-8) into the
//    Worker with stand-ins for connect(), DNS-over-HTTPS and the public relays; nothing may throw, and every target that reaches
//    connect() or a public relay must be a public IP literal on an allowed port.
// The oracle is independent of the Worker: WHATWG URL parsing (what a resolver or socket reads) and node:net BlockList ranges.
// usage: node tests/relay-fuzz.mjs   (SEED=n, HOSTS=n, FRAMES=n, WORKER_JS=<file> for another version)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const FILE = process.env.WORKER_JS || 'relay/worker.js';
const SEED = +(process.env.SEED || 20261226),
  N_HOSTS = +(process.env.HOSTS || 20000),
  N_FRAMES = +(process.env.FRAMES || 6000);
const t00 = Date.now();
const enc = new TextEncoder(),
  dec = new TextDecoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- seeded random ----
let st = SEED >>> 0;
const rnd = () => {
  st = (st + 0x6d2b79f5) >>> 0;
  let t = st;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (n) => Math.floor(rnd() * n);
const pick = (a) => a[int(a.length)];
const chance = (p) => rnd() < p;

// ---- the oracle ----
const priv = new net.BlockList();
for (const [a, n] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['192.0.0.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
])
  priv.addSubnet(a, n, 'ipv4');
for (const [a, n] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
])
  priv.addSubnet(a, n, 'ipv6');
const v6words = (ip) => {
  // 8 words of a canonical IPv6 (URL already expanded embedded IPv4 into hex)
  const [l, r] = ip.split('::'),
    a = l ? l.split(':') : [],
    b = r !== undefined ? (r ? r.split(':') : []) : null;
  const w = b === null ? a : [...a, ...Array(8 - a.length - b.length).fill('0'), ...b];
  return w.map((x) => parseInt(x, 16));
};
const v4of = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
function privateIp(ip) {
  // ip as URL prints it: dotted IPv4 or bracketed IPv6
  if (!ip.startsWith('[')) return priv.check(ip, 'ipv4');
  const s = ip.slice(1, -1);
  if (priv.check(s, 'ipv6')) return true;
  const w = v6words(s);
  const zero5 = w.slice(0, 5).every((x) => x === 0);
  if (zero5 && (w[5] === 0xffff || w[5] === 0)) return priv.check(v4of(w[6], w[7]), 'ipv4'); // mapped ::ffff:a.b.c.d, compatible ::a.b.c.d
  if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0))
    return priv.check(v4of(w[6], w[7]), 'ipv4'); // NAT64
  if (w[0] === 0x2002) return priv.check(v4of(w[1], w[2]), 'ipv4'); // 6to4
  return false;
}
// what a host string really names: { ip } (canonical literal), { name }, or null (no valid host: nothing to reach)
function target(h) {
  let u;
  try {
    u = new URL('http://' + (h.includes(':') && !h.startsWith('[') ? '[' + h + ']' : h) + '/');
  } catch (e) {
    return null;
  }
  if (u.username || u.password || u.port || u.pathname !== '/' || u.search || u.hash) return { tricky: u.hostname }; // userinfo, port...
  const n = u.hostname.replace(/\.$/, '');
  if (n.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(n)) return { ip: n };
  return { name: n };
}
const localName = (n) => n === 'localhost' || n.endsWith('.localhost');

// ---- host generator ----
const PRIV4 = [
  [127, 0, 0, 1],
  [10, 1, 2, 3],
  [192, 168, 1, 1],
  [172, 16, 0, 9],
  [169, 254, 169, 254],
  [100, 64, 0, 1],
  [0, 0, 0, 0],
  [224, 0, 0, 1],
  [255, 255, 255, 255],
  [127, 1, 2, 3],
];
const PUB4 = [
  [8, 8, 8, 8],
  [93, 184, 216, 34],
  [1, 1, 1, 1],
  [151, 101, 1, 69],
];
const DOTS = ['.', '。', '．', '｡'];
const full = (s) => s.replace(/[0-9]/g, (d) => String.fromCharCode(0xff10 + +d));
function v4form(o) {
  const n = ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0;
  const num = (x) =>
    pick([String(x), '0x' + x.toString(16), '0X' + x.toString(16).toUpperCase(), '0' + x.toString(8), '00' + x]);
  let s = pick([
    () => o.join('.'),
    () => o.map(num).join('.'),
    () => num(n),
    () => `${num(o[0])}.${num((o[1] << 16) | (o[2] << 8) | o[3])}`,
    () => `${num(o[0])}.${num(o[1])}.${num((o[2] << 8) | o[3])}`,
    () => o.map((x) => '0'.repeat(int(3)) + x).join('.'),
  ])();
  if (chance(0.3)) {
    const d = pick(DOTS);
    s = s.replace(/\./g, () => (chance(0.7) ? d : '.'));
  }
  if (chance(0.15)) s = full(s);
  return s;
}
function v6form(o) {
  // o: IPv4 octets embedded in an IPv6 form, or null for a pure IPv6
  const h = o ? [(o[0] << 8) | o[1], (o[2] << 8) | o[3]].map((x) => x.toString(16)) : null;
  const s = o
    ? pick([
        `::ffff:${o.join('.')}`,
        `::ffff:${h[0]}:${h[1]}`,
        `0:0:0:0:0:ffff:${h[0]}:${h[1]}`,
        `::${o.join('.')}`,
        `::${h[0]}:${h[1]}`,
        `64:ff9b::${h[0]}:${h[1]}`,
        `64:ff9b::${o.join('.')}`,
        `2002:${h[0]}:${h[1]}::1`,
        `0000:0000:0000:0000:0000:ffff:${o.join('.')}`,
      ])
    : pick([
        '::1',
        '0:0:0:0:0:0:0:1',
        '0::1',
        '::',
        '0:0::0',
        'fe80::1',
        'FE80::abcd',
        'fc00::1',
        'fd12:3456::1',
        'ff02::1',
        '0000:0000:0000:0000:0000:0000:0000:0001',
        '2606:4700::1111',
        '2001:4860:4860::8888',
        'febf::1',
        'fe80::1%25lo',
      ]);
  return chance(0.3) ? '[' + s + ']' : chance(0.2) ? s.toUpperCase() : s;
}
const NAMES = [
  'localhost',
  'LOCALHOST',
  'localhost.',
  'ⓛocalhost',
  'locaⅼhost',
  'a.localhost',
  'x.local',
  'db.internal',
  'r.lan',
  'example.com',
  'own.example',
  'cf.example',
  'ünïcode.example',
  'xn--nxasmq6b.example',
  'a'.repeat(70) + '.example',
  'evil.example',
  '127.0.0.1.nip.io',
  'rebind.example',
  'nx.example',
  'mixed.example',
  'six.example',
];
function host() {
  let h = pick([
    () => v4form(pick(PRIV4)),
    () => v4form(pick(PRIV4)),
    () => v4form(pick(PUB4)),
    () => v6form(pick(PRIV4)),
    () => v6form(null),
    () => v6form(pick(PUB4)),
    () => pick(NAMES),
    () => Array.from({ length: 1 + int(12) }, () => String.fromCodePoint(int(0x3000))).join(''),
  ])();
  if (chance(0.08)) h += pick(['.', ':80', ':443', '%00', ' ', '\t', '#', '?', '/x', '\\']);
  if (chance(0.05)) h = pick(['user@', 'a:b@', 'evil.com@', 'x%40']) + h;
  if (chance(0.03)) h = h.replace(/[a-z]/g, (c) => (chance(0.5) ? c.toUpperCase() : c));
  return h;
}

// ---- load the Worker with stand-ins ----
const reached = []; // { via, host, port }
let stubCount = 0;
const REFUSED = 'proxy request failed, cannot connect to the specified address.';
globalThis.fakeConnect = ({ hostname, port }) => {
  reached.push({ via: 'Cloudflare connect', host: hostname, port });
  if (++stubCount % 3 === 0) {
    // some public addresses act like Cloudflare hosts: the stream goes on to a public relay
    const no = Promise.reject(new Error(REFUSED));
    no.catch(() => {});
    return {
      opened: no,
      readable: new ReadableStream(),
      writable: new WritableStream({ write: () => no }),
      close() {},
    };
  }
  return {
    opened: Promise.resolve(),
    readable: new ReadableStream({ start() {} }),
    writable: new WritableStream({ write() {} }),
    close() {},
  };
};
class Side {
  constructor() {
    this.on = { message: [], close: [], error: [] };
    this.open = true;
  }
  accept() {}
  addEventListener(t, f) {
    this.on[t].push(f);
  }
  fire(t, ev) {
    for (const f of this.on[t]) f(ev);
  }
  send(d) {
    if (!this.open) return;
    const c = (typeof d === 'string' ? enc.encode(d) : d).slice().buffer;
    queueMicrotask(() => this.peer.fire('message', { data: c }));
  }
  close() {
    if (!this.open) return;
    this.open = this.peer.open = false;
    queueMicrotask(() => {
      this.peer.fire('close', {});
      this.fire('close', {});
    });
  }
}
const pair = () => {
  const a = new Side(),
    b = new Side();
  a.peer = b;
  b.peer = a;
  return [a, b];
};
globalThis.WebSocketPair = class {
  constructor() {
    [this[0], this[1]] = pair();
  }
};
globalThis.Response = class {
  constructor(body, o = {}) {
    this.body = body;
    this.status = o.status || 200;
    this.webSocket = o.webSocket;
  }
};
const DNS = {
  'example.com': ['93.184.216.34'],
  'own.example': ['93.184.216.35'],
  'cf.example': ['104.16.0.1'],
  'evil.example': ['10.0.0.5'],
  '127.0.0.1.nip.io': ['127.0.0.1'],
  'mixed.example': ['93.184.216.36', '192.168.0.1'],
  'six.example': ['0:0:0:0:0:0:0:1'],
  'xn--nxasmq6b.example': ['93.184.216.37'],
  'xn--ncode-bsa1c.example': ['93.184.216.38'],
};
let rebinds = 0;
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.startsWith('https://cloudflare-dns.com/dns-query')) {
    const q = new URL(url),
      name = q.searchParams.get('name'),
      type = q.searchParams.get('type');
    const ips = name === 'rebind.example' ? (rebinds++ === 0 ? ['93.184.216.39'] : ['127.0.0.1']) : DNS[name] || null;
    const want = (ip) => ip.includes(':') === (type === 'AAAA');
    return {
      status: 200,
      json: async () => ({
        Status: ips ? 0 : 3,
        Answer: (ips || []).filter(want).map((data) => ({ type: type === 'A' ? 1 : 28, data })),
      }),
    };
  }
  const [mine, relay] = pair(); // a public relay: records each CONNECT, then stays quiet
  relay.addEventListener('message', (ev) => {
    const m = new Uint8Array(ev.data);
    if (m[0] === 1 && m.length >= 8)
      reached.push({
        via: 'public relay ' + new URL(url).host,
        host: dec.decode(m.subarray(8)),
        port: m[6] | (m[7] << 8),
      });
  });
  setTimeout(() => relay.open && relay.send(Uint8Array.of(3, 0, 0, 0, 0, 128, 0, 0, 0)), 1);
  return { status: 101, webSocket: mine };
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rz-')),
  copy = path.join(dir, 'worker.mjs');
fs.writeFileSync(
  copy,
  fs
    .readFileSync(FILE, 'utf8')
    .replace(/^import \{ connect \} from 'cloudflare:sockets';$/m, 'const connect = (o) => globalThis.fakeConnect(o);'),
);
const mod = await import(pathToFileURL(copy).href),
  worker = mod.default;
const thrown = [];
process.on('uncaughtException', (e) =>
  thrown.push('uncaught: ' + (e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e)),
);
process.on('unhandledRejection', (e) => thrown.push('unhandled rejection: ' + (e && e.message)));

// ---- part 1: hosts ----
const finds = new Map(); // kind -> example list
const note = (kind, ex) => {
  const l = finds.get(kind) || [];
  if (l.length < 4 && !l.includes(ex)) l.push(ex);
  finds.set(kind, l);
  l.n = (l.n || 0) + 1;
};
let hostCases = 0,
  hostPrivate = 0,
  hostPassed = 0;
for (let i = 0; i < N_HOSTS; i++) {
  const h = host();
  hostCases++;
  let out;
  try {
    const n = mod.normHost ? mod.normHost(h) : h;
    out = n && !mod.blockedHost(n) ? n : null;
  } catch (e) {
    note('throws in normHost/blockedHost', h);
    continue;
  }
  const t = target(h);
  const bad = t && (t.tricky || (t.ip && privateIp(t.ip)) || (t.name && localName(t.name)));
  if (bad) hostPrivate++;
  if (out) hostPassed++;
  if (bad && out)
    note(
      t.tricky ? 'a host with a port, userinfo or path passes the locks' : 'private target passes the locks',
      `${JSON.stringify(h)} -> ${out}`,
    );
  // what the Worker passes on must itself be a clean host: a literal or a name, never with a port or other parts
  if (out && !t)
    note('passes the locks but is no valid host (a socket may read it its own way)', `${JSON.stringify(h)} -> ${out}`);
}

// ---- part 2: frames ----
const env = { RELAY_HMAC: 'fuzz only', TURNSTILE_SECRET: 'fuzz only' };
async function session() {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(env.RELAY_HMAC),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const exp = Math.floor(Date.now() / 1000) + 300;
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, enc.encode('wisp1:' + exp))).toString('base64url');
  const headers = new Map([
    ['Upgrade', 'websocket'],
    ['Origin', 'http://localhost'],
  ]);
  const r = await worker.fetch(
    { url: 'https://relay.example/?t=' + exp + '.' + sig, headers: { get: (k) => headers.get(k) || null } },
    env,
  );
  return r.webSocket;
}
const frame = (type, id, body) => {
  const o = new Uint8Array(5 + body.length);
  o[0] = type;
  new DataView(o.buffer).setUint32(1, id >>> 0, true);
  o.set(body, 5);
  return o;
};
const bytes = (n) => Uint8Array.from({ length: n }, () => int(256));
function randomFrame(ids) {
  const id = chance(0.1) ? pick([0, 0xffffffff, int(1 << 30)]) : ids.length && chance(0.4) ? pick(ids) : 1 + int(64);
  const port = chance(0.6) ? pick([80, 443, 22, 9418]) : pick([0, 25, 465, 587, 8080, 65535, 3306, 6379, int(65536)]);
  const kind = chance(0.9) ? 1 : pick([0, 2, 3, 255]);
  const hostBytes = chance(0.07)
    ? bytes(1 + int(40))
    : chance(0.02)
      ? enc.encode('a'.repeat(300 + int(3000)))
      : enc.encode(host());
  return pick([
    () => frame(1, id, Uint8Array.of(kind, port & 255, port >> 8, ...hostBytes)),
    () => frame(1, id, Uint8Array.of(kind, port & 255, port >> 8, ...hostBytes)),
    () => frame(1, id, Uint8Array.of(kind, port & 255, port >> 8, ...hostBytes)),
    () => frame(1, id, bytes(int(4))),
    () => frame(2, id, bytes(int(64))),
    () => frame(2, id, bytes(70000 + int(70000))),
    () => frame(3, id, bytes(int(8))),
    () => frame(4, id, bytes(int(2))),
    () => frame(int(256), id, bytes(int(32))),
    () => bytes(int(5)),
    () => bytes(int(40)),
    () => frame(1, id, Uint8Array.of(1, 80, 0, 0xc0, 0xaf, 0xff, 0xfe)),
  ])();
}
let frames = 0,
  sessions = 0;
while (frames < N_FRAMES) {
  const ws = await session();
  sessions++;
  const ids = [];
  for (let k = 0; k < 40 && frames < N_FRAMES; k++, frames++) {
    const f = randomFrame(ids);
    if (f[0] === 1 && f.length >= 5) ids.push(new DataView(f.buffer).getUint32(1, true));
    if (chance(0.03)) ws.send('text frame');
    else ws.send(f);
    if (k % 8 === 0) await sleep(0);
  }
  await sleep(5);
  ws.close();
}
await sleep(300); // DoH answers and refused connects settle
let toStubs = 0;
for (const r of reached) {
  toStubs++;
  const t = target(r.host),
    where = `${r.via} got ${JSON.stringify(r.host)}:${r.port}`;
  if (!t || t.tricky) note('a stub got something that is no clean host', where);
  else if (t.name) note('a stub got a name, not the checked address (rebinding)', where);
  else if (privateIp(t.ip)) note('a private address reached a stub', where);
  if (![80, 443, 22, 9418].includes(r.port)) note('a locked port reached a stub', where);
}
for (const e of thrown) note('throws while handling frames', e.slice(0, 200));

// ---- summary ----
const ms = Date.now() - t00;
console.log(
  `hosts: ${hostCases} cases (${hostPrivate} with a private or tricky target), ${hostPassed} passed the locks`,
);
console.log(
  `frames: ${frames} in ${sessions} sessions; ${toStubs} reached connect() or a public relay (more = the fuzz went deeper)`,
);
const rows = [];
const kinds = [
  'throws in normHost/blockedHost',
  'throws while handling frames',
  'private target passes the locks',
  'a host with a port, userinfo or path passes the locks',
  'passes the locks but is no valid host (a socket may read it its own way)',
  'a private address reached a stub',
  'a stub got a name, not the checked address (rebinding)',
  'a stub got something that is no clean host',
  'a locked port reached a stub',
];
for (const k of kinds) {
  const l = finds.get(k);
  rows.push((l ? 'FAIL ' : 'OK   ') + `${k}: ${l ? l.n + ' cases, e.g. ' + l.join(' ; ') : 'none'}`);
}
for (const [k, l] of finds) if (!kinds.includes(k)) rows.push(`FAIL ${k}: ${l.n} cases, e.g. ${l.join(' ; ')}`);
rows.push(
  (toStubs >= 50 ? 'OK   ' : 'FAIL ') + `the fuzz reaches the stubs (${toStubs}, 50 wanted: else it tests nothing)`,
);
rows.push((ms < 60000 ? 'OK   ' : 'FAIL ') + `time ${(ms / 1000).toFixed(1)} s (under 60 wanted)`);
const bad = rows.filter((r) => r.startsWith('FAIL')).length;
console.log(
  `=== SUMMARY ===\nSEC-FUZZ seed ${SEED}: ${rows.length - bad} of ${rows.length} checks OK (more is better)`,
);
console.log(rows.join('\n') + '\nRESULT ' + (bad ? 'FAIL' : 'OK'));
process.exit(bad ? 1 : 0);
