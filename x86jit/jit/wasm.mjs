// What: a small wasm binary writer: LEB128 numbers, sections, vectors, names, value types and the opcode table OP.
// Next: jit/helpers.mjs and jit/region.mjs build modules with it.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

// ---------------------------------------------------------------- wasm writer
export const uleb = (out, v) => {
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
};
export const sleb = (out, v) => {
  v = BigInt(v);
  for (;;) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    if ((v === 0n && !(b & 0x40)) || (v === -1n && b & 0x40)) {
      out.push(b);
      return;
    }
    out.push(b | 0x80);
  }
};
const append = (out, a) => {
  for (let i = 0; i < a.length; i++) out.push(a[i]);
};
export const section = (out, id, body) => {
  out.push(id);
  uleb(out, body.length);
  append(out, body);
};
export const vec = (items) => {
  const o = [];
  uleb(o, items.length);
  items.forEach((x) => append(o, x));
  return o;
};
export const str = (s) => {
  const o = [];
  uleb(o, s.length);
  o.push(...new TextEncoder().encode(s));
  return o;
};
export const I32 = 0x7f,
  I64 = 0x7e;
// opcodes
export const OP = {
  unreachable: 0,
  block: 2,
  loop: 3,
  if: 4,
  else: 5,
  end: 0x0b,
  br: 0x0c,
  br_if: 0x0d,
  br_table: 0x0e,
  ret: 0x0f,
  call: 0x10,
  drop: 0x1a,
  select: 0x1b,
  lget: 0x20,
  lset: 0x21,
  ltee: 0x22,
  i32load: 0x28,
  i64load: 0x29,
  i64load8u: 0x31,
  i64load32u: 0x35,
  i64load16u: 0x33,
  i64store16: 0x3d,
  ext8s: 0xc2,
  ext16s: 0xc3,
  ext32s: 0xc4,
  i64store: 0x37,
  i64store8: 0x3c,
  i64store32: 0x3e,
  i32c: 0x41,
  i64c: 0x42,
  i32eqz: 0x45,
  i32eq: 0x46,
  i32ne: 0x47,
  i32lts: 0x48,
  i32ltu: 0x49,
  i32gts: 0x4a,
  i32gtu: 0x4b,
  i32les: 0x4c,
  i32leu: 0x4d,
  i32ges: 0x4e,
  i32geu: 0x4f,
  i64eqz: 0x50,
  i64eq: 0x51,
  i64ne: 0x52,
  i64lts: 0x53,
  i64ltu: 0x54,
  i64gts: 0x55,
  i64gtu: 0x56,
  i64les: 0x57,
  i64leu: 0x58,
  i64ges: 0x59,
  i64geu: 0x5a,
  i32add: 0x6a,
  i32mul: 0x6c,
  i32and: 0x71,
  i32or: 0x72,
  i32xor: 0x73,
  i32shl: 0x74,
  i32shru: 0x76,
  i32popcnt: 0x69,
  i64add: 0x7c,
  i64sub: 0x7d,
  i64mul: 0x7e,
  i64and: 0x83,
  i64or: 0x84,
  i64xor: 0x85,
  i64shl: 0x86,
  i64shru: 0x88,
  i64shrs: 0x87,
  i64popcnt: 0x7b,
  i64ctz: 0x7a,
  i32sub: 0x6b,
  i64rotl: 0x89,
  i64rotr: 0x8a,
  i32rotl: 0x77,
  i32rotr: 0x78,
  wrap: 0xa7,
  extu: 0xad,
};
