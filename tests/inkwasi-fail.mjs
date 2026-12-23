// INKWASI-FAIL: a WebAssembly program that cannot start must end with a message, never leave the terminal waiting, and
// must not block the next start of the same file. A fake guest stub speaks inkwasi.js's protocol (HELLO, module, REPLY).
// node tests/inkwasi-fail.mjs   (no packages, no Linux)
import { serveInkWasi } from '../inkwasi.js';
const res = [];
const check = async (name, f) => {
  let r; try { r = await f(); } catch (e) { r = 'threw ' + e.message; }
  res.push(r === true); console.log((r === true ? 'OK   ' : 'FAIL ') + name + (r === true ? '' : ' -> ' + r));
};
const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
let accept; const srv = serveInkWasi({ listen: (port, cb) => { accept = cb; return { close() {} }; } }, {});
let pid = 100;
// one start of a file of `size` bytes: resolves when the stub's process ends: { exit, text } or { closed } or 'hung'
function start(ino, size, bytes = wasm) {
  const me = ++pid, frame = (type, p) => { const b = new Uint8Array(8 + p.length), d = new DataView(b.buffer); d.setUint32(0, p.length, true); d.setUint32(4, type, true); b.set(p, 8); return b; };
  let up, text = '', asked = false;
  const readable = new ReadableStream({ start: (c) => { up = c; } });
  const run = new Promise((end) => {
    const writable = new WritableStream({ write: (b) => {
      const d = new DataView(b.buffer, b.byteOffset), type = d.getUint32(4, true);
      if (type === 16) { asked = !!b[8]; if (asked) { up.enqueue(frame(3, bytes)); up.enqueue(frame(4, new Uint8Array(0))); } return; }
      if (type !== 17) return;
      const nr = d.getUint32(8, true), dl = d.getUint32(16, true);
      if (nr === 231) { try { up.close(); } catch {} end({ exit: Number(d.getBigInt64(24, true)), text, asked }); return; }
      if (nr === 1) text += new TextDecoder().decode(b.subarray(72, 72 + dl));
      const r = new Uint8Array(8); new DataView(r.buffer).setBigInt64(0, BigInt(dl), true); up.enqueue(frame(5, r));
    } });
    const info = new TextEncoder().encode('/t.wasm\0t.wasm\0'), h = new Uint8Array(56 + info.length), d = new DataView(h.buffer);
    d.setUint32(0, me, true); d.setUint32(4, 65536, true); d.setBigUint64(8, 4096n, true); d.setBigUint64(24, BigInt(ino), true); d.setBigUint64(32, BigInt(size), true); h.set(info, 56);
    up.enqueue(frame(1, h));
    accept({ readable, writable, close: () => end({ closed: true, text, asked }), reset: () => end({ closed: true, text }) });
  });
  return Promise.race([run, new Promise((r) => setTimeout(() => r('hung'), 3000))]);
}
const show = (x) => (x === 'hung' ? 'hung for 3 s' : JSON.stringify(x));

const RealU8 = globalThis.Uint8Array;
await check('no memory for a big program: it ends, and the next start of that file does not hang', async () => {
  globalThis.Uint8Array = new Proxy(RealU8, { construct: (T, a) => { if (a[0] === 777777) throw new RangeError('Array buffer allocation failed'); return Reflect.construct(T, a); } });
  let a, b; try { a = await start(1, 777777); b = await start(1, 777777); } finally { globalThis.Uint8Array = RealU8; }
  const left = srv.stats.running; return (a.exit === 127 && b.exit === 127 && /not enough memory/.test(b.text) && left === 0) || `first ${show(a)}, second ${show(b)}, programs still listed ${left}`;
});
await check('no memory for the call buffer: the program ends', async () => {
  const S = globalThis.SharedArrayBuffer; globalThis.SharedArrayBuffer = class { constructor() { throw new RangeError('Array buffer allocation failed'); } };
  let a; try { a = await start(2, wasm.length); } finally { globalThis.SharedArrayBuffer = S; }
  return (a.exit === 126 && /could not start/.test(a.text) && srv.stats.running === 0) || `${show(a)}, programs still listed ${srv.stats.running}`;
});
await check('a file that is not a program: message and exit 127', async () => {
  const a = await start(3, 8, new RealU8(8)); return (a.exit === 127 && /inkwasi:/.test(a.text)) || show(a);
});
// (module (memory (export "memory") 1) (func (export "_start") ...)); a body with "unreachable" traps
const exported = (name, kind) => [name.length, ...Buffer.from(name), kind, 0];
const program = (...body) => new RealU8([...wasm, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 3, 1, 0, 1, 7, 19, 2, ...exported('memory', 2),
  ...exported('_start', 0), 10, 4 + body.length, 1, 2 + body.length, 0, ...body, 11]);
await check('a real program in a real Worker of Node: it ends with 0, one that traps with 134', async () => {
  const ends = [], files = [[4, program()], [5, program(0)], [4, program()]];
  for (const [ino, bytes] of files) ends.push((await start(ino, bytes.length, bytes)).exit);
  return ends.join() === '0,134,0' || ends.join();
});
srv.close();
const bad = res.filter((x) => !x).length;
console.log('=== SUMMARY ===');
console.log(`${bad ? 'FAIL' : 'OK'} inkwasi-fail: ${res.length - bad}/${res.length} cases`);
process.exit(bad ? 1 : 0);
