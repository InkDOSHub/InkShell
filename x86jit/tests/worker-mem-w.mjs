// X86-WEBKIT-MEM: one Worker of the memory probe (tests/worker-mem.mjs). It builds what one x86run Worker holds, step by
// step (scenario in the message), then stays alive holding it, so the driver can read the browser's RSS per Worker.
// Scenarios: empty | import | mach | touch | interp | jit | regions | regmod | reginst | bare | bareshared | modules | modown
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
    } else if (['g64', 'g32', 'gread', 'gwrite', 'sread', 'swrite'].includes(s)) {
      // n x 10,000 steps: 64-bit BigInt arithmetic only (g64), read q[7] (gread), write q[7] = BigInt (gwrite)
      // opts.mem: a wasm memory exists in this Worker first (pages), opts.big: as a plain ArrayBuffer instead
      if (e.data.pmem) keep.push(e.data.pmem, new Uint8Array(e.data.pmem.buffer));
      if (opts.modmem) {
        // a memory defined and exported by a module (not new WebAssembly.Memory)
        const u = [];
        for (let x = opts.modmem; ; ) {
          const b = x & 0x7f;
          x >>>= 7;
          if (!x) {
            u.push(b);
            break;
          }
          u.push(b | 0x80);
        }
        const mb = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 1 + 1 + u.length, 1, 0, ...u, 7, 5, 1, 1, 0x6d, 2, 0];
        keep.push(new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(mb))).exports.m);
      }
      if (opts.mem) keep.push(new WebAssembly.Memory({ initial: opts.mem }));
      if (opts.smem) keep.push(new WebAssembly.Memory({ initial: opts.smem, maximum: opts.smem, shared: true }));
      if (opts.sab) keep.push(new SharedArrayBuffer(opts.sab << 16));
      if (opts.big) keep.push(new ArrayBuffer(opts.big << 16));
      const q = new BigUint64Array(new ArrayBuffer(256));
      q[7] = s === 'sread' ? 5n : 0xfedcba9876543210n;
      let x = 0xfedcba9876543210n,
        y = 0;
      // opts.nudge: every opts.every steps, allocate and drop an ArrayBuffer of opts.nudge KB (a GC nudge)
      const every = opts.every || 100000;
      let nudged = 0;
      for (let i = 0; i < n * 10000; i++)
        if (opts.nudge && i % every === 0) nudged += new ArrayBuffer(opts.nudge << 10).byteLength;
        else if (s === 'g64') x = (x * 3n + BigInt(i)) & 0xffffffffffffffffn;
        else if (s === 'g32') x = (x + 8n) & 0xffffffn;
        else if (s === 'gread' || s === 'sread') y ^= Number(q[7] & 1n);
        else if (s === 'swrite') q[7] = BigInt(i & 0xffffff);
        else q[7] = BigInt(i) | 0x8000000000000000n;
      info.x = Number(x & 255n) + y;
    } else if (s === 'loopq' || s === 'loopdv' || s === 'loopq2') {
      // n x 10,000 BigInt steps on a typed array / DataView over a wasm memory (as the interpreter's registers)
      const mem = new WebAssembly.Memory({ initial: 4109 });
      const q = s === 'loopq2' ? new BigUint64Array(new ArrayBuffer(256)) : new BigUint64Array(mem.buffer, 0, 32),
        dv = new DataView(mem.buffer);
      keep.push(mem);
      for (let i = 0; i < n * 10000; i++)
        if (s === 'loopdv') dv.setBigUint64(65536 + (i & 0xffff) * 8, BigInt(i) & 0xffffffffn, true);
        else q[7] += 8n;
      info.x = Number(q[7] & 255n);
    } else if (s === 'garbage' || s === 'garbagearr') {
      // n x 10,000 short-lived BigInts (or small arrays), nothing kept: does garbage alone stay resident?
      let x = 1n,
        a = 0;
      for (let i = 0; i < n * 10000; i++)
        if (s === 'garbage') x = (x * 3n + BigInt(i)) & 0xffffffffffffn;
        else a += [i, i + 1, i + 2].length;
      info.x = Number(x & 255n) + a;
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
        if (s === 'interp' || s === 'jit' || s === 'regions' || s === 'regmod' || s === 'reginst') {
          const bytes = new Uint8Array(await (await fetch('bin/' + prog)).arrayBuffer());
          core.loadElf(m, bytes, [prog, ...args], []);
          const entry = m.q[16];
          const r = core.run(m, { mode: s === 'interp' ? 'interp' : 'jit', tlb: false, ...opts });
          info.compiles = r.compiles;
          info.exit = m.exited;
          // 7-Zip's benchmark: its total rating (Tot: line, last number = rating, MIPS)
          const tot = m.out.join('').match(/Tot:\s+\d+\s+(\d+)\s+(\d+)/);
          if (tot) info.rating = +tot[2];
          m.u8.fill(1, 65536 + (32 << 20), 65536 + (32 << 20) + (mb << 20));
          if (s === 'regmod' || s === 'reginst') {
            // one region's bytes (captured from compileRegion), then n Modules of them (regmod), or one Module and
            // n Instances of it (reginst): which of the two costs memory per region
            let bytes = null;
            const M0 = WebAssembly.Module;
            WebAssembly.Module = function (b) {
              bytes = b;
              return new M0(b);
            };
            core.compileRegion(m, [entry], false, 'auto');
            WebAssembly.Module = M0;
            const imp = { e: { mem: m.memory, tlbfill: () => 0, mulovf: () => 0 } };
            const one = new M0(bytes);
            for (let i = 0; i < n; i++) keep.push(s === 'regmod' ? new M0(bytes) : new WebAssembly.Instance(one, imp));
            info.wasmBytes = bytes.length;
          }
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
