// REPLY-MEM: on a page that is not cross-origin isolated, each call of a WebAssembly program goes program -> sw.js ->
// inkwasi.js -> Linux. An answered call must not stay in memory (each can carry up to 2 MB; an iPhone tab has little room).
// Sends 200 answers of 1 MB through sw.js, then through inkwasi.js, and measures what a garbage collection leaves.
// node --expose-gc tests/reply-mem.mjs   (no packages, no Linux)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const MB = 1 << 20, N = 200, MAX = 20, res = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const held = async () => { for (let i = 0; i < 3; i++) { globalThis.gc(); await wait(20); } return process.memoryUsage().arrayBuffers / MB; };
const check = (name, got, kept) => { const ok = got === N && kept <= MAX; res.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${got} of ${N} MB answered, ${Math.round(kept)} MB still held (max ${MAX})`); };

{ // sw.js: a "__wasi" request, answered over the BroadcastChannel
  const on = {};
  class BC { postMessage(m) { setImmediate(() => this.onmessage({ data: { id: m.id, body: new ArrayBuffer(MB) } })); } }
  vm.runInNewContext(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), { self: { addEventListener: (t, f) => { on[t] = f; } }, location: new URL('https://x.test/sw.js'), BroadcastChannel: BC, Response, Headers, URL, setTimeout, clearTimeout });
  const before = await held(); let got = 0;
  for (let i = 0; i < N; i++) {
    let p; on.fetch({ request: { url: 'https://x.test/__wasi?s=1', method: 'POST', headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(8) }, respondWith: (x) => { p = x; } });
    got += (await (await p).arrayBuffer()).byteLength / MB;
  }
  check('sw.js', got, await held() - before);
}
{ // inkwasi.js: the host side of the same path, with a fake guest stub that answers every call with 1 MB
  globalThis.window = {}; // a page, not Node
  let bc, up, accept, answered = null;
  globalThis.BroadcastChannel = class { constructor() { bc = this; } postMessage(m) { const f = answered; answered = null; f(m.body.byteLength); } close() {} };
  globalThis.Worker = class { postMessage() {} terminate() {} };
  const { serveInkWasi } = await import('../inkwasi.js'), { pack } = await import('../wasi.js');
  serveInkWasi({ listen: (port, cb) => { accept = cb; return { close() {} }; } }, { sid: 't' });
  const frame = (type, p) => { const b = new Uint8Array(8 + p.length), d = new DataView(b.buffer); d.setUint32(0, p.length, true); d.setUint32(4, type, true); b.set(p, 8); return b; };
  const readable = new ReadableStream({ start: (c) => { up = c; } }), started = new Promise((go) => {
    accept({ readable, close() {}, writable: new WritableStream({ write: (b) => {
      const type = b[4];
      if (type === 16) { up.enqueue(frame(3, new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))); up.enqueue(frame(4, new Uint8Array(0))); setTimeout(go, 100); } else if (type === 17) up.enqueue(frame(5, new Uint8Array(8 + MB)));
    } }) });
  });
  const info = new TextEncoder().encode('/t.wasm\0t.wasm\0'), h = new Uint8Array(56 + info.length), d = new DataView(h.buffer);
  d.setUint32(0, 7, true); d.setUint32(4, 65536, true); d.setBigUint64(32, 8n, true); h.set(info, 56); up.enqueue(frame(1, h));
  await started;
  const before = await held(); let got = 0;
  for (let i = 1; i <= N; i++) got += Math.floor(await new Promise((r) => { answered = r; const b = pack({ op: 'call', pid: 7, by: 7, nr: 0, a: [0, 0, MB], outLen: MB, seq: i }); bc.onmessage({ data: { id: i, body: b.buffer } }); }) / MB);
  check('inkwasi.js', got, await held() - before);
}
const bad = res.filter((x) => !x).length;
console.log('=== SUMMARY ===');
console.log(`${bad ? 'FAIL' : 'OK'} reply-mem: ${res.length - bad}/${res.length} (smaller is better)`);
process.exit(bad ? 1 : 0);
