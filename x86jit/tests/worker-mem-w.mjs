// X86-WEBKIT-MEM: one Worker of the memory probe (tests/worker-mem.mjs). It builds what one x86run Worker holds, step by
// step (scenario in the message), then stays alive holding it, so the driver can read the browser's RSS per Worker.
// Scenarios: empty | import | mach | touch | interp | jit | regions | bare | bareshared | modules | modown
// N = module count (regions/modules/modown), MB = window megabytes touched (default 20).
const say = (o) => self.postMessage(o);
const keep = [];
self.onmessage = async (e) => {
  const { s, n = 0, mb = 20, prog = 'sum_reg.10000000', args = [], opts = {} } = e.data;
  const t0 = performance.now();
  const info = {};
  try {
    if (s === 'empty') {
      // nothing
    } else if (s === 'bare' || s === 'bareshared') {
      // a wasm memory as large as the machine's (256 MB window + TLB + PROF), mb MB touched; no x86jit
      const pages = 4096 + 1 + 4 + 8;
      const mem =
        s === 'bare'
          ? new WebAssembly.Memory({ initial: pages })
          : new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
      new Uint8Array(mem.buffer).fill(1, 65536, 65536 + (mb << 20));
      keep.push(mem);
    } else if (s === 'modules' || s === 'modown') {
      // n tiny modules, each with its own Instance: imported memory (as x86jit regions) or a 1-page memory of its own
      const mem = new WebAssembly.Memory({ initial: 4109 });
      new Uint8Array(mem.buffer).fill(1, 65536, 65536 + (mb << 20));
      keep.push(mem);
      for (let i = 0; i < n; i++) {
        const b = tiny(s === 'modown', i);
        const mod = new WebAssembly.Module(b);
        const inst = new WebAssembly.Instance(mod, s === 'modown' ? {} : { e: { mem } });
        inst.exports.run(i);
        keep.push(inst);
      }
    } else {
      const core = await import('../core.mjs?v=24');
      if (s !== 'import') {
        const m = core.makeMachine({});
        keep.push(m);
        if (s === 'touch') m.u8.fill(1, 65536, 65536 + (mb << 20));
        if (s === 'interp' || s === 'jit' || s === 'regions') {
          const bytes = new Uint8Array(await (await fetch('bin/' + prog)).arrayBuffer());
          core.loadElf(m, bytes, [prog, ...args], []);
          const entry = m.q[16];
          const r = core.run(m, { mode: s === 'interp' ? 'interp' : 'jit', tlb: false, ...opts });
          info.compiles = r.compiles;
          info.exit = m.exited;
          m.u8.fill(1, 65536 + (32 << 20), 65536 + (32 << 20) + (mb << 20));
          if (s === 'regions') {
            // n more region modules (Module + Instance each, as a real program's hot code makes them)
            const regs = [];
            let bytesTotal = 0;
            for (let i = 0; i < n; i++) {
              const reg = core.compileRegion(m, [entry], false, 'auto');
              bytesTotal += reg.size;
              regs.push(reg);
            }
            keep.push(regs);
            info.wasmBytes = bytesTotal;
          }
        }
      }
    }
    info.ms = Math.round(performance.now() - t0);
    say({ ok: true, info });
  } catch (err) {
    say({ ok: false, err: String((err && err.stack) || err) });
  }
};

// a tiny module: (func run (param i32) (result i32)) that stores its argument; imports memory e.mem or defines one page
function tiny(own, salt) {
  const u = (x) => {
    const o = [];
    do {
      let b = x & 0x7f;
      x >>>= 7;
      if (x) b |= 0x80;
      o.push(b);
    } while (x);
    return o;
  };
  const sec = (id, body) => [id, ...u(body.length), ...body];
  const str = (s) => [s.length, ...[...s].map((c) => c.charCodeAt(0))];
  const body = [0, 0x41, ...sleb(salt * 8), 0x20, 0, 0x36, 2, 0, 0x20, 0, 0x0b];
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  out.push(...sec(1, [1, 0x60, 1, 0x7f, 1, 0x7f]));
  if (!own) out.push(...sec(2, [1, ...str('e'), ...str('mem'), 2, 0, ...u(4109)]));
  out.push(...sec(3, [1, 0]));
  if (own) out.push(...sec(5, [1, 0, 1]));
  out.push(...sec(7, [1, ...str('run'), 0, 0]));
  out.push(...sec(10, [1, ...u(body.length), ...body]));
  return new Uint8Array(out);
}
function sleb(x) {
  const o = [];
  for (;;) {
    const b = x & 0x7f;
    x >>= 7;
    if ((x === 0 && !(b & 0x40)) || (x === -1 && b & 0x40)) {
      o.push(b);
      return o;
    }
    o.push(b | 0x80);
  }
}
