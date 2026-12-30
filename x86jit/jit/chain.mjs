// What: region chaining in wasm: one small module whose disp() calls a region and, when the region jumps to a block
// start another region holds, calls that region straight away (call_indirect), so the JS run loop sees only syscalls,
// budget exits, misses and one hop in SAMPLE. Next: core.mjs run() fills the table and the lookup cache.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import { I32, I64, OP, section, sleb, str, uleb, vec } from './wasm.mjs?v=1';

// Lookup cache in the CPU page (bytes 4096..36863, below the guest window; fork copies it, run() clears it):
// CACHE_N direct-mapped entries of 16 bytes { rip i64, region id i32, block index i32 }. A miss returns to JS.
export const CACHE = 4096,
  CACHE_N = 2048;
const slot = (rip) => {
  const x = Number(BigInt.asUintN(32, rip));
  return CACHE + (((x ^ (x >>> 12)) & (CACHE_N - 1)) << 4);
};
// One chained hop in SAMPLE returns to JS (reason 3), which counts it SAMPLE times on its region edge: merges (core.mjs)
// still see how often control goes from one region to another, and the loop comes back to JS at least every SAMPLE hops.
export const SAMPLE = 16;

// disp(id, idx) -> reason | lastId << 2. reason: 0 jump out (q[16] = rip, not in the cache), 1 syscall, 2 budget
// (q[16] = block index in region lastId), 3 sampled hop (q[16] = rip, a block start of a compiled region).
function dispBody() {
  const c = [];
  const ID = 0,
    IDX = 1,
    R = 2,
    RIP = 3,
    E = 4;
  const g = (l) => c.push(OP.lget, l),
    s = (l) => c.push(OP.lset, l),
    i32 = (v) => {
      c.push(OP.i32c);
      sleb(c, v);
    };
  const ret = (reason) => {
    // return reason | id << 2 (reason on the stack when reason is null)
    if (reason !== null) i32(reason);
    g(ID);
    i32(2);
    c.push(OP.i32shl, OP.i32or, OP.ret);
  };
  c.push(OP.loop, 0x40);
  g(IDX);
  g(ID);
  c.push(0x11, 0, 0); // call_indirect type 0 (the regions' run(i32) -> i32), table 0
  s(R);
  g(R);
  c.push(OP.if, 0x40);
  g(R);
  ret(null);
  c.push(OP.end);
  // rip = q[16]; e = slot(rip)
  i32(0);
  c.push(OP.i64load, 3);
  uleb(c, 128);
  s(RIP);
  g(RIP);
  c.push(OP.wrap, 0x22, R); // local.tee R (R reused as the low 32 bits)
  g(R);
  i32(12);
  c.push(OP.i32shru, OP.i32xor);
  i32(CACHE_N - 1);
  c.push(OP.i32and);
  i32(4);
  c.push(OP.i32shl);
  i32(CACHE);
  c.push(OP.i32add);
  s(E);
  g(E);
  c.push(OP.i64load, 3, 0);
  g(RIP);
  c.push(OP.i64ne, OP.if, 0x40);
  ret(0);
  c.push(OP.end);
  // sampled hop: back to JS
  c.push(0x23, 0); // global.get 0 (countdown)
  i32(1);
  c.push(OP.i32sub, 0x22, R, 0x24, 0); // local.tee R, global.set 0
  g(R);
  c.push(OP.i32eqz, OP.if, 0x40);
  i32(SAMPLE);
  c.push(0x24, 0);
  ret(3);
  c.push(OP.end);
  g(E);
  c.push(OP.i32load, 2, 8);
  s(ID);
  g(E);
  c.push(OP.i32load, 2, 12);
  s(IDX);
  c.push(0x23, 1); // global 1: chained hops (statistics)
  i32(1);
  c.push(OP.i32add, 0x24, 1);
  c.push(OP.br, 0, OP.end, OP.unreachable, OP.end);
  const o = [];
  uleb(o, 3);
  o.push(1, I32, 1, I64, 1, I32); // locals 2 (R) i32, 3 (RIP) i64, 4 (E) i32
  return [...o, ...c];
}

const lebOf = (v) => {
  const o = [];
  sleb(o, v);
  return o;
};
// makeChain(m): the dispatcher for one run() on machine m. add(id, run) puts a region's function in the table;
// put(rip, id, idx) caches a block start; clear() empties the cache.
export function makeChain(m) {
  const body = dispBody();
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  section(
    out,
    1,
    vec([
      [0x60, 1, I32, 1, I32],
      [0x60, 2, I32, I32, 1, I32],
      [0x60, 0, 1, I32],
    ]),
  );
  section(out, 2, vec([[...str('e'), ...str('mem'), 2, 0, 0]])); // memory, minimum 0 pages (the machine's)
  section(out, 3, vec([[1], [2]])); // disp, hops
  section(out, 4, vec([[0x70, 0, 64]])); // funcref table, 64 slots to start
  section(
    out,
    6,
    vec([
      [I32, 1, OP.i32c, ...lebOf(SAMPLE), OP.end], // countdown to the next sampled hop
      [I32, 1, OP.i32c, 0, OP.end],
    ]),
  );
  section(
    out,
    7,
    vec([
      [...str('disp'), 0, 0],
      [...str('table'), 1, 0],
      [...str('hops'), 0, 1], // a function, not an exported mutable global
    ]),
  );
  const lb = [];
  uleb(lb, body.length);
  section(
    out,
    10,
    vec([
      [...lb, ...body],
      [4, 0, 0x23, 1, OP.end],
    ]),
  ); // hops(): global.get 1
  const inst = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(out)), { e: { mem: m.memory } });
  const { disp, table, hops } = inst.exports;
  const ch = {
    disp,
    hops: () => hops() >>> 0,
    add(id, run) {
      if (id >= table.length) table.grow(Math.max(id + 1 - table.length, table.length));
      table.set(id, run);
    },
    put(rip, id, idx) {
      const e = slot(rip);
      m.dv.setBigUint64(e, rip, true);
      m.dv.setUint32(e + 8, id, true);
      m.dv.setUint32(e + 12, idx, true);
    },
    clear() {
      m.u8.fill(0, CACHE, CACHE + CACHE_N * 16); // rip 0 is never a block start (below BASE)
    },
  };
  ch.clear();
  return ch;
}
