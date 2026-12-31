// Microbench: plain wasm loads/stores on a shared vs non-shared imported memory, in a Worker of a cross-origin isolated page.
import http from 'node:http';
const pwm = await import(process.env.PW);
const pw = pwm.webkit ? pwm : pwm.default;
const B = process.env.BROWSER || 'webkit';
// module bytes: (import "e" "m" (memory min max [shared])) (func (export "f") (param i32) (result i32) loop: s += load(a); store(a, s); a = (a+4)&mask )
function mod(shared, pages, extra = 'none') {
  const u = (n) => {
    const o = [];
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n) b |= 0x80;
      o.push(b);
    } while (n);
    return o;
  };
  const sec = (id, b) => [id, ...u(b.length), ...b];
  const str = (s) => [...u(s.length), ...[...s].map((c) => c.charCodeAt(0))];
  const type = sec(1, [1, 0x60, 1, 0x7f, 1, 0x7f]);
  const imp = sec(2, [1, ...str('e'), ...str('m'), 2, shared ? 3 : 1, ...u(pages), ...u(pages)]);
  const fn = sec(3, [1, 0]);
  const exp = sec(7, [1, ...str('f'), 0, 0]);
  // locals: 2 x i32 (a, s); param 0 = n
  const body = [
    1,
    2,
    0x7f,
    0x03,
    0x40, // loop
    0x20,
    1,
    0x20,
    2,
    0x20,
    1,
    0x28,
    2,
    0,
    0x6a,
    0x22,
    2,
    0x36,
    2,
    0, // store(a, s = s + load(a))
    ...(extra === 'aload' ? [0x20, 2, 0x41, 0, 0xfe, 0x10, 2, 0, 0x6a, 0x21, 2] : []), // s += i32.atomic.load(0)
    ...(extra === 'armw' ? [0x41, 0, 0x41, 1, 0xfe, 0x1e, 2, 0, 0x1a] : []), // drop(i32.atomic.rmw.add(0, 1))
    ...(extra === 'astore' ? [0x41, 0, 0x20, 2, 0xfe, 0x17, 2, 0] : []), // i32.atomic.store(0, s)
    0x20,
    1,
    0x41,
    4,
    0x6a,
    0x41,
    ...sleb(0xfffffc & 0xffffff),
    0x71,
    0x21,
    1, // a = (a+4) & 0xfffffc (16 MB window)
    0x20,
    0,
    0x41,
    1,
    0x6b,
    0x22,
    0,
    0x0d,
    0, // br_if n-- != 0
    0x0b,
    0x20,
    2,
    0x0b,
  ];
  function sleb(n) {
    const o = [];
    for (;;) {
      let b = n & 0x7f;
      n >>= 7;
      if ((n === 0 && !(b & 0x40)) || (n === -1 && b & 0x40)) {
        o.push(b);
        return o;
      }
      o.push(b | 0x80);
    }
  }
  const code = sec(10, [1, ...u(body.length), ...body]);
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...type, ...imp, ...fn, ...exp, ...code]);
}
const worker = `onmessage = async (ev) => {
  const out = {};
  for (const [name, bytes, shared, pages] of ev.data) { try {
    const m = new WebAssembly.Memory({ initial: pages, maximum: pages, shared });
    const { instance } = await WebAssembly.instantiate(bytes, { e: { m } });
    const f = instance.exports.f; f(1e6);
    const ts = [];
    for (let i = 0; i < 7; i++) { const t = performance.now(); f(5e7); ts.push(performance.now() - t); }
    ts.sort((a, b) => a - b); out[name] = ts[3];
  } catch (e) { out[name] = NaN; out.err = (out.err || '') + name + ': ' + e + '; '; } }
  postMessage(out);
};`;
const cases = [];
for (const pages of [256, 16384])
  for (const sh of [false, true])
    cases.push([`${sh ? 'shared' : 'plain'} ${(pages * 64) / 1024} MB`, [...mod(sh, pages)], sh, pages]);
for (const x of ['aload', 'astore', 'armw'])
  for (const sh of [false, true])
    cases.push([`${sh ? 'shared' : 'plain'} 16 MB + ${x}`, [...mod(sh, 256, x)], sh, 256]);
const H = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'content-type': 'text/html',
};
const srv = http
  .createServer((q, r) => {
    if (q.url === '/w.js') {
      r.writeHead(200, { ...H, 'content-type': 'text/javascript' });
      r.end(worker);
    } else {
      r.writeHead(200, H);
      r.end('<!doctype html>');
    }
  })
  .listen(8178);
const br = await pw[B].launch();
const p = await br.newPage();
await p.goto('http://localhost:8178/');
const res = [];
for (let round = 0; round < +(process.env.ROUNDS || 3); round++)
  res.push(
    await p.evaluate(
      (cs) =>
        new Promise((ok) => {
          const w = new Worker('/w.js');
          w.onmessage = (e) => {
            ok(e.data);
            w.terminate();
          };
          w.onerror = (e) => ok({ err: 'worker error ' + e.message });
          w.postMessage(cs.map(([n, b, s, pg]) => [n, new Uint8Array(b), s, pg]));
        }),
      cases,
    ),
  );
await br.close();
srv.close();
console.log('=== SUMMARY ===');
for (const r of res) if (r.err) console.log('errors: ' + r.err);
for (const [n] of cases)
  console.log(
    `[container-${B}] ${n}: ${res.map((r) => Number(r[n]).toFixed(0)).join(' / ')} ms for 5e7 load+add+store (smaller = better)`,
  );
