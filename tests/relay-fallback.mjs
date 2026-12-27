// RELAY-FALLBACK: relay/worker.js with a Cloudflare-hosted host, which a Worker cannot reach itself. No network and no browser: Cloudflare's
// API (connect, WebSocketPair, fetch) and two public relays are small stand-ins here, so refusals come exactly where a check wants them.
// usage: node tests/relay-fallback.mjs   (WORKER_JS=<file> to run it on another version)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FILE = process.env.WORKER_JS || 'relay/worker.js';
const CF_HOST = 'cf.example', OWN_HOST = 'own.example';
const REFUSED = 'proxy request failed, cannot connect to the specified address.';
const enc = new TextEncoder(), dec = new TextDecoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
const check = (ok, name) => { rows.push((ok ? 'OK   ' : 'FAIL ') + name); console.log(rows.at(-1)); };

// ---- stand-ins for Cloudflare ----
class Side { // one end of a WebSocket
  constructor() { this.on = { message: [], close: [], error: [] }; this.open = true; }
  accept() {}
  addEventListener(type, f) { this.on[type].push(f); }
  fire(type, ev) { for (const f of this.on[type]) f(ev); }
  send(data) {
    if (!this.open) throw new Error('closed');
    const copy = data.slice().buffer;
    queueMicrotask(() => this.peer.fire('message', { data: copy }));
  }
  close() {
    if (!this.open) return;
    this.open = this.peer.open = false;
    queueMicrotask(() => { this.peer.fire('close', {}); this.fire('close', {}); });
  }
}
const pair = () => { const a = new Side(), b = new Side(); a.peer = b; b.peer = a; return [a, b]; };
globalThis.WebSocketPair = class { constructor() { [this[0], this[1]] = pair(); } };
globalThis.Response = class { constructor(body, o = {}) { this.body = body; this.status = o.status || 200; this.webSocket = o.webSocket; } };

// SEC-DNS: a stand-in DNS-over-HTTPS resolver (names -> addresses; a missing name has no answer) and the names a Worker's connect()
// refuses like a Cloudflare host (a private address: Cloudflare will not connect there, the old relay then forwarded the name)
// An entry is a list of addresses, { cname, ips } (a CNAME answer, then the addresses it ends at), or a function of how many times
// the name's A record was asked (DNS rebinding: public first, private after)
const asks = new Map();
const DNS = { [CF_HOST]: ['104.16.0.1'], [OWN_HOST]: ['93.184.216.34', '2606:2800:220:1::1'], '127.0.0.1.nip.io': ['127.0.0.1'],
  '10.0.0.1.sslip.io': ['10.0.0.1'], 'localtest.me': ['127.0.0.1', '::1'], 'mixed.example': ['93.184.216.36', '127.0.0.1'],
  'cname.example': { cname: 'internal.example.', ips: ['10.1.2.3'] }, 'rebind.example': (n) => (n === 1 ? ['93.184.216.35'] : ['127.0.0.1']),
  'rebind-cf.example': (n) => (n === 1 ? ['104.16.0.2'] : ['127.0.0.1']), 'six.example': ['0:0:0:0:0:0:0:1'] };
const CF_IPS = new Set(['104.16.0.1', '104.16.0.2']); // Cloudflare addresses: connect() refuses them like a Cloudflare name
const PRIVATE_NAMES = new Set(['127.0.0.1.nip.io', '10.0.0.1.sslip.io', 'localtest.me']);
const dnsAsked = [];
let connects = 0;
const connected = [];
globalThis.fakeConnect = ({ hostname }) => {
  connects++;
  connected.push(hostname);
  if (hostname === CF_HOST || CF_IPS.has(hostname) || PRIVATE_NAMES.has(hostname)) {
    const no = Promise.reject(new Error(REFUSED));
    no.catch(() => {});
    return { opened: no, readable: new ReadableStream(), writable: new WritableStream({ write: () => no }), close() {} };
  }
  let out;
  const readable = new ReadableStream({ start(c) { out = c; } });
  return { opened: Promise.resolve(), readable, writable: new WritableStream({ write(u8) { out.enqueue(enc.encode('own ' + dec.decode(u8))); } }), close() {} };
};

const packet = (type, id, body) => {
  const o = new Uint8Array(5 + body.length);
  o[0] = type;
  new DataView(o.buffer).setUint32(1, id, true);
  o.set(body, 5);
  return o;
};
const number = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const parse = (data) => { const m = new Uint8Array(data); return { type: m[0], id: new DataView(data).getUint32(1, true), body: m.subarray(5) }; };

// ---- the public relays ----
// Each check sets `net`: refuse(n, url) says if WebSocket number n is refused, onData(link, id, text, nth) answers, window = packets a stream may send
let net;
const reset = (o = {}) => { connects = 0; net = { opened: [], via: [], links: [], got: [], overrun: 0, closes: 0, window: 128, refuse: () => false, onConnect: () => {}, onData: echo, ...o }; };
const echo = (link, id, text) => link.data(id, 'server ' + text);
globalThis.fetch = async (url, opts) => {
  if (String(url).startsWith('https://cloudflare-dns.com/dns-query')) {
    const q = new URL(url), name = q.searchParams.get('name'), type = q.searchParams.get('type');
    dnsAsked.push(name);
    if (type === 'A') asks.set(name, (asks.get(name) || 0) + 1);
    let e = DNS[name];
    if (typeof e === 'function') e = e(asks.get(name) || 1);
    const cname = e && e.cname ? [{ type: 5, data: e.cname }] : [];
    const ips = ((e && e.ips) || e || []).filter((ip) => ip.includes(':') === (type === 'AAAA'));
    const Answer = [...cname, ...ips.map((data) => ({ type: type === 'A' ? 1 : 28, data }))];
    return { status: 200, json: async () => ({ Status: e ? 0 : 3, Answer }) };
  }
  net.opened.push(url);
  (net.origins ||= []).push(opts?.headers?.Origin);
  if (net.delay) await sleep(net.delay(url)); // NET-CF: a relay slow to open
  if (net.refuse(net.opened.length, url)) return { status: 525, webSocket: null };
  const [worker, relay] = pair();
  const streams = new Map();
  const link = {
    url, streams,
    data: (id, text) => relay.send(packet(2, id, enc.encode(text))),
    end: (id, reason) => { streams.delete(id); relay.send(packet(4, id, Uint8Array.of(reason))); },
    more: (id, n) => {
      const s = streams.get(id);
      if (!s) return; // the client closed the stream while the credit was on its way
      s.credit += n;
      relay.send(packet(3, id, number(s.credit)));
    },
    die: () => relay.close(),
  };
  net.links.push(link);
  relay.addEventListener('message', (ev) => {
    const { type, id, body } = parse(ev.data);
    if (type === 1) (net.hosts ||= []).push(new TextDecoder().decode(body.subarray(3))); // the host the Worker asked for
    if (type === 1) { net.via.push(url); streams.set(id, { credit: net.window, packets: 0 }); net.onConnect(link, id); return; }
    const s = streams.get(id);
    if (type === 4) { net.closes++; streams.delete(id); return; }
    if (!s) return;
    if (--s.credit < 0) net.overrun++;
    net.got.push(dec.decode(body));
    net.onData(link, id, dec.decode(body), ++s.packets);
  });
  setTimeout(() => relay.open && relay.send(packet(3, 0, number(net.window))), 5);
  return { status: 101, webSocket: worker };
};

// ---- a client of our relay ----
const env = { RELAY_HMAC: 'test only', TURNSTILE_SECRET: 'test only' };
async function relayUrl() {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.RELAY_HMAC), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const exp = Math.floor(Date.now() / 1000) + 300;
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, enc.encode('wisp1:' + exp))).toString('base64url');
  return 'https://relay.example/?t=' + exp + '.' + sig;
}
async function client(worker, query = '') {
  const url = (await relayUrl()) + query;
  const headers = new Map([['Upgrade', 'websocket'], ['Origin', 'http://localhost']]);
  const answer = await worker.fetch({ url, headers: { get: (k) => headers.get(k) || null } }, env);
  const ws = answer.webSocket, streams = new Map();
  let nextId = 1;
  ws.addEventListener('message', (ev) => {
    const { type, id, body } = parse(ev.data), s = streams.get(id);
    if (s && type === 2) s.text += dec.decode(body);
    if (s && type === 4) { s.reason = body[0]; s.closes++; }
    if (s && type === 0xf0) s.legs.push(body[0]); // NET-CF: which way the stream's bytes came
  });
  return {
    close: () => ws.close(),
    open(host, port, ...texts) {
      const id = nextId++, s = { id, text: '', reason: null, closes: 0, legs: [] };
      streams.set(id, s);
      ws.send(packet(1, id, Uint8Array.of(1, port & 255, port >> 8, ...enc.encode(host))));
      s.send = (t) => ws.send(packet(2, id, enc.encode(t)));
      s.close = () => ws.send(packet(4, id, Uint8Array.of(2)));
      texts.forEach(s.send);
      return s;
    },
  };
}
const until = async (f, ms = 6000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(10)) if (f()) return true; return false; };
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// ---- checks ----
const checks = {
  async burst(c) {
    reset({ refuse: (_n, url) => url.includes('anura') && net.opened.length < 3 });
    const s = many(12, (i) => c.open(CF_HOST, 443, 'hello ' + i));
    await until(() => s.every((x) => x.text || x.reason));
    const ok = s.filter((x, i) => x.text === 'server hello ' + i).length;
    // NET-REGRESS: a stream that comes after the refusal waits for anura's next try (0.3 s backoff) instead of going straight to
    // mercurywork, so 1 anura retry may come on a slow machine (the old "exactly 2" held only for streams all set up before the refusal)
    const an = net.opened.filter((u) => u.includes('anura')).length, me = net.opened.filter((u) => u.includes('mercury')).length;
    check(ok === 12 && net.opened.length <= 3 && an >= 1 && an <= 2 && me === 1,
      `12 at once, anura refuses its first WebSocket: ${ok} of 12 answered, ${net.opened.length} WebSockets opened (anura ${an}, mercurywork ${me}; 12 and at most 3 wanted: mercurywork 1, anura 1 + at most 1 retry)`);
    await sleep(350);
    const before = connects, again = many(12, (i) => c.open(CF_HOST, 443, 'more ' + i));
    await until(() => again.every((x) => x.text || x.reason));
    const ok2 = again.filter((x) => x.text).length;
    check(ok2 === 12 && net.opened.length === 3 && connects === before, `12 more: ${ok2} of 12 answered, ${net.opened.length - 2} new WebSocket (1 wanted: anura again), ${connects - before} new connect() (0 wanted)`);
    await sleep(50);
    const third = c.open(CF_HOST, 443, 'hello');
    await until(() => third.text);
    check(net.via.at(-1).includes('anura'), `once anura is open, the next stream takes it (${net.via.at(-1)})`);
    c.close();
    check(await until(() => linkGone()), 'session closed: the WebSocket to the public relay is closed too');
  },
  async secondRelay(c) {
    let first;
    reset({ refuse: (_n, url) => { first ??= url; return url === first; } });
    const s = c.open(CF_HOST, 443, 'hello');
    await until(() => s.text || s.reason);
    check(s.text === 'server hello', `one public relay refuses always: the other one answers (${s.text || 'CLOSE ' + s.reason})`);
  },
  async allRefuse(c) {
    reset({ refuse: () => true });
    const s = c.open(CF_HOST, 443, 'hello'), t = Date.now();
    await until(() => s.reason, 25000);
    await sleep(50);
    check(s.reason === 0x42 && s.closes === 1 && net.opened.length <= 16, `both refuse always: one CLOSE 0x${(s.reason || 0).toString(16)} after ${((Date.now() - t) / 1000).toFixed(1)} s, ${net.opened.length} WebSockets tried (at most 16)`);
  },
  async deadHost(c) {
    reset({ onConnect: (l, id) => l.end(id, 0x42) });
    const s = c.open(CF_HOST, 443, 'hello'), t = Date.now();
    await until(() => s.reason);
    const ms = Date.now() - t;
    check(s.reason === 0x42 && ms < 1500, `a host that nobody reaches: CLOSE 0x${(s.reason || 0).toString(16)} after ${ms} ms (under 1500 wanted)`);
  },
  async replay(c) {
    let turn = 0;
    reset({ onData: (l, id, text, nth) => { if (nth === 2) { if (++turn === 1) l.end(id, 0x03); else echo(l, id, text); } } });
    const s = c.open(CF_HOST, 443, 'one', 'two');
    await until(() => s.text || s.reason);
    check(s.text === 'server two' && net.got.join() === 'one,two,one,two', `closed before the first byte: sent again in order (${net.got.join()}), answered`);
  },
  async tooMany(c) {
    reset({ onConnect: (l, id) => { if (l.url === net.opened[0]) l.end(id, 0x49); } });
    const s = many(5, () => c.open(CF_HOST, 443, 'hello'));
    await until(() => s.every((x) => x.text || x.reason));
    check(s.every((x) => x.text === 'server hello'), `one public relay says "too many" (0x49): ${s.filter((x) => x.text).length} of 5 answered by the other`);
  },
  async allBusy(c) {
    const t = Date.now();
    reset({ refuse: (_n, url) => url.includes('anura'), onConnect: (l, id) => { if (Date.now() - t < 9000) l.end(id, 0x49); } });
    const s = many(5, () => c.open(CF_HOST, 443, 'hello'));
    await until(() => s.every((x) => x.text || x.reason), 15000);
    const ok = s.filter((x) => x.text).length;
    check(ok === 5, `mercurywork says "too many" for 9 s and anura refuses: ${ok} of 5 answered after ${((Date.now() - t) / 1000).toFixed(1)} s`);
  },
  async noReplayAfterByte(c) {
    reset({ onData: (l, id, text) => { echo(l, id, text); l.end(id, 0x03); } });
    const s = c.open(CF_HOST, 443, 'hello');
    await until(() => s.reason);
    await sleep(900);
    check(s.reason === 0x03 && s.closes === 1 && net.got.length === 1, `closed after the first byte: never sent again (server got it ${net.got.length} time), CLOSE 0x${(s.reason || 0).toString(16)}`);
  },
  async plainHttp(c) {
    reset({ onData: (l, id) => l.end(id, 0x03) });
    const post = c.open(CF_HOST, 80, 'POST /pay HTTP/1.1\r\n\r\n');
    await until(() => post.reason);
    await sleep(900);
    check(post.reason && net.got.length === 1, `plain HTTP POST closed without an answer: reached the server ${net.got.length} time (1 wanted)`);
    let n = 0;
    reset({ onData: (l, id, text) => (++n === 1 ? l.end(id, 0x03) : echo(l, id, text)) });
    const get = c.open(CF_HOST, 80, 'GET / HTTP/1.1\r\n\r\n');
    await until(() => get.text || get.reason);
    check(get.text.startsWith('server GET'), 'plain HTTP GET closed without an answer: sent again, answered');
  },
  async linkDies(c) {
    reset({ onData: (l, id, text) => { if (text !== 'quiet' || net.links.length > 1) echo(l, id, text); } });
    const a = c.open(CF_HOST, 443, 'talks'), b = c.open(CF_HOST, 443, 'quiet');
    await until(() => a.text && net.got.length === 2);
    net.links[0].die();
    await until(() => a.reason && b.text);
    check(a.reason === 0x03 && b.text === 'server quiet', `public relay goes away: the stream with an answer closes (0x${(a.reason || 0).toString(16)}), the one without starts again (${b.text || 'no answer'})`);
  },
  async credit(c) {
    reset({ window: 4, onData: (l, id, _t, nth) => { if (nth % 4 === 0) setTimeout(() => l.more(id, 4), 1); if (nth === 200) l.data(id, 'all'); } });
    const s = c.open(CF_HOST, 443, ...many(200, (i) => String(i)));
    await until(() => s.text || s.reason);
    const inOrder = net.got.join() === many(200, String).join();
    check(s.text === 'all' && inOrder && !net.overrun, `upload of 200 packets, 4 allowed at a time: in order ${inOrder}, ${net.overrun} sent too early (0 wanted)`);
  },
  async clientCloses(c) {
    reset({ onData: () => {} });
    const s = c.open(CF_HOST, 443, 'hello'), other = c.open(CF_HOST, 443, 'hello');
    await until(() => net.got.length === 2);
    s.close();
    check(await until(() => net.closes === 1) && !other.reason, 'client closes one stream: the public relay is told, the other stream stays');
  },
  async locks(c) {
    reset();
    const first = c.open(CF_HOST, 443, 'hello');
    await until(() => first.text);
    const before = net.got.length, bad = [[CF_HOST, 25], [CF_HOST, 8080], ['127.0.0.1', 80], ['localhost', 443]].map(([h, p]) => c.open(h, p, 'x'));
    await until(() => bad.every((x) => x.reason));
    check(bad.every((x) => x.reason === 0x48) && net.got.length === before, 'locks come first: port 25, port 8080, 127.0.0.1 and localhost get 0x48, nothing is forwarded');
    const own = c.open(OWN_HOST, 443, 'hello'), opened = net.opened.length;
    await until(() => own.text);
    check(own.text === 'own hello' && net.opened.length === opened, 'a host the Worker can reach never goes through a public relay');
  },
};
// NET-CF: anura (7-22 MB/s) before mercurywork (0.5-0.6 MB/s per stream, run 51947912040), and the leg told to the page
const via = () => net.via.map((u) => new URL(u).host).join(', ');
checks.waitAnura = async (c) => {
  reset({ delay: (url) => (url.includes('anura') ? 5000 : 0) });
  const s = c.open(CF_HOST, 443, 'hello'), t = Date.now();
  await until(() => s.text || s.reason);
  check(s.text === 'server hello' && net.via.at(-1).includes('anura'),
    `anura opens in 5 s, mercurywork at once: the stream waits for anura (${via()}, ${Date.now() - t} ms)`);
};
checks.notOnOpenMercury = async (c) => {
  const anuraTries = () => net.opened.filter((u) => u.includes('anura')).length;
  reset({ refuse: (_n, url) => url.includes('anura') && anuraTries() < 2, delay: (url) => (url.includes('anura') ? 600 : 0) });
  const a = c.open(CF_HOST, 443, 'one');
  await until(() => a.text || a.reason);
  await sleep(350); // LINK_GAP_MS
  const b = c.open(CF_HOST, 443, 'two');
  await until(() => b.text || b.reason);
  check(a.text === 'server one' && net.via[0].includes('mercury') && b.text === 'server two' && net.via.at(-1).includes('anura'),
    `anura refused once, mercurywork open: the next stream still waits for anura (${via()})`);
};
checks.anuraAgain = async (c) => {
  // anura refuses: the streams go on via mercurywork, anura is asked again at most 16 times a minute (NET-REGRESS: was 8, then once per
  // 30 s, never after 16 in a session), and once it answers it carries the next stream after at most the 2 s backoff
  let refusing = true;
  reset({ refuse: (_n, url) => refusing && url.includes('anura') });
  const anura = () => net.opened.filter((u) => u.includes('anura')).length;
  let ok = 0;
  for (let i = 0; i < 10; i++) {
    const s = c.open(CF_HOST, 443, 'n' + i);
    await until(() => s.text || s.reason);
    if (s.text === 'server n' + i) ok++;
    await sleep(350);
  }
  const tried = anura();
  refusing = false;
  await sleep(2500); // the longest backoff (LINK_BACKOFF_MS) and a margin
  const s = c.open(CF_HOST, 443, 'later');
  await until(() => s.text || s.reason);
  check(ok === 10 && tried >= 2 && tried <= 16 && s.text === 'server later' && net.via.at(-1).includes('anura'),
    `anura refuses: ${ok} of 10 answered by mercurywork, anura tried ${tried} (2-16 wanted); 2.5 s after it answers again: ${new URL(net.via.at(-1)).host}`);
};
checks.legsAsked = async () => {
  reset();
  const c = await client(worker, '&legs=1');
  const cf = c.open(CF_HOST, 443, 'hello'), own = c.open(OWN_HOST, 443, 'hello');
  await until(() => cf.text && own.text);
  await sleep(20);
  c.close();
  check(cf.legs.join() === '2' && own.legs.join() === '1',
    `?legs=1: one leg packet per stream (Cloudflare host ${cf.legs.join() || 'none'}: 2 = anura; own reach ${own.legs.join() || 'none'}: 1 = direct)`);
};
// SEC-DNS: hosts that must never be reached, and which layer refuses each: blockedHost (the text), DNS (an address is private or
// there is none), or, the old hole, Cloudflare's connect() refusing a private address and the name FORWARDED to a public relay
checks.secDns = async (c) => {
  const cases = [
    ['127.0.0.1.nip.io', 80], ['10.0.0.1.sslip.io', 443], ['localtest.me', 80], ['nx.example', 80], ['localhost.', 80],
    ['[::ffff:127.0.0.1]', 80], ['::ffff:7f00:1', 80], ['2130706433', 80], ['0x7f000001', 80], ['0177.0.0.1', 80], ['0x7f.1', 80],
    ['8.8.8.8', 8080], ['127。0。0。1', 80], ['１２７.０.０.１', 80], ['ⓛocalhost', 80], ['evil.com@127.0.0.1', 80], ['mixed.example', 80], ['cname.example', 80],
    // SEC-FUZZ classes (main let them reach connect()): a port in the host, long IPv6 loopback, NAT64/6to4 with 127.0.0.1 inside,
    // a DoH AAAA answer in the long form
    ['127.0.0.1:80', 80], ['localhost:22', 22], ['[::1]:443', 443], ['0:0:0:0:0:0:0:1', 80], ['0::1', 80], ['0:0:0:0:0:ffff:7f00:1', 80],
    ['64:ff9b::7f00:1', 80], ['2002:7f00:1::1', 80], ['six.example', 80],
  ];
  for (const [host, port] of cases) {
    reset();
    const c0 = connected.length, d0 = dnsAsked.length;
    const s = c.open(host, port, 'GET / HTTP/1.0\r\n\r\n');
    await until(() => s.reason !== null || s.text, 3000);
    const reached = connected.length > c0, forwarded = net.via.length > 0, asked = dnsAsked.slice(d0).includes(host);
    const layer = forwarded ? 'public relay (FORWARDED)' : reached ? 'Cloudflare connect (reached)'
      : asked ? 'DoH check (private or no answer)' : 'blockedHost or port lock (the text)';
    const said = s.reason === null ? 'no CLOSE' : 'CLOSE 0x' + s.reason.toString(16);
    check(s.reason === 0x48 && !reached && !forwarded && !s.text, `SEC-DNS ${host}:${port} refused before any connection: ${said}, layer: ${layer}`);
  }
  reset();
  const ok = c.open(OWN_HOST, 443, 'hello');
  await until(() => ok.text || ok.reason);
  check(ok.text === 'own hello', `SEC-DNS a public name still connects (${OWN_HOST}: ${ok.text || 'CLOSE 0x' + (ok.reason || 0).toString(16)})`);
  reset();
  const c0 = connected.length, v6 = c.open('[2606:4700:0:0::1111]', 443, 'hello');
  await until(() => v6.text || v6.reason);
  const got = `${connected.slice(c0).at(-1)}: ${v6.text || 'CLOSE 0x' + (v6.reason || 0).toString(16)}`;
  check(v6.text === 'own hello' && connected.at(-1) === '2606:4700::1111', `SEC-FUZZ a public IPv6 literal still connects, in the short form (${got})`);
};
// SEC-DNS anti-rebinding: a name answers public first and private after; connect() and the public relay must get the 1st checked
// address, never the name (which they would resolve again). The second stream on the same name uses the session's cached answer.
checks.rebinding = async (c) => {
  for (const [name, port, wantVia] of [['rebind.example', 80, false], ['rebind-cf.example', 443, true]]) {
    const want = name === 'rebind.example' ? '93.184.216.35' : '104.16.0.2';
    for (const round of [1, 2]) {
      reset();
      const c0 = connected.length;
      const s = c.open(name, port, 'hi');
      await until(() => s.text || s.reason !== null, 3000);
      const got = wantVia ? (net.hosts || []).at(-1) : connected.slice(c0).at(-1);
      const where = wantVia ? 'public relay' : 'Cloudflare connect';
      check(got === want, `SEC-DNS rebinding ${name} stream ${round}: ${where} got ${got} (${want} wanted, never the name)`);
    }
  }
};
// SEC6/SEC-DNS: the terminal's own origin may ask for a token (CORS preflight 204), a foreign one may not (403); the public relays
// are opened with the terminal's own origin (measured 26/12: anura and mercurywork accept it)
checks.origins = async (c) => {
  const pre = async (origin) => {
    const h = new Map([['Origin', origin], ['Access-Control-Request-Method', 'POST']]);
    const r = await worker.fetch({ url: 'https://relay.example/token', method: 'OPTIONS', headers: { get: (k) => h.get(k) || null } }, env);
    return r.status;
  };
  const [own, evil] = [await pre('https://inkterminal.github.io'), await pre('https://evil.example')];
  check(own === 204 && evil === 403, `token preflight: inkterminal.github.io ${own} (204 wanted), evil.example ${evil} (403 wanted)`);
  reset();
  const s = c.open(CF_HOST, 443, 'hello');
  await until(() => s.text || s.reason);
  check(net.origins?.[0] === 'https://inkterminal.github.io', `public relays are opened with Origin ${net.origins?.[0]} (inkterminal.github.io wanted)`);
};
checks.legsNotAsked = async (c) => {
  reset();
  const cf = c.open(CF_HOST, 443, 'hello'), own = c.open(OWN_HOST, 443, 'hello');
  await until(() => cf.text && own.text);
  await sleep(20);
  check(!cf.legs.length && !own.legs.length,
    `without ?legs=1 no leg packet (old pages and the engine see only Wisp): ${cf.legs.length + own.legs.length} sent`);
};
const linkGone = () => goneCount() === net.links.length;
const goneCount = () => net.links.filter((l) => { try { l.data(999, ''); return false; } catch (e) { return true; } }).length;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-')), copy = path.join(dir, 'worker.mjs');
fs.writeFileSync(copy, fs.readFileSync(FILE, 'utf8').replace(/^import \{ connect \} from 'cloudflare:sockets';$/m, 'const connect = (o) => globalThis.fakeConnect(o);'));
const { default: worker } = await import(pathToFileURL(copy).href);
fs.rmSync(dir, { recursive: true });
for (const [name, run] of Object.entries(checks)) {
  const c = await client(worker);
  try { await run(c); } catch (e) { check(false, `${name}: ${e.message}`); }
  c.close();
  await sleep(20);
}
const bad = rows.filter((r) => r.startsWith('FAIL')).length;
console.log(`=== SUMMARY ===\nRELAY-FALLBACK: ${rows.length - bad} of ${rows.length} checks OK (more is better)`);
console.log(rows.join('\n') + '\nRESULT ' + (bad ? 'FAIL' : 'OK'));
process.exit(bad ? 1 : 0);
