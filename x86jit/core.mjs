// x86-64 -> WebAssembly front end, milestone M1 (MIT). Written from the spec
// (docs/X86-JIT-SPEC.md) and the Intel/AMD manuals only.
//
// One wasm memory holds the CPU state, a software TLB and a flat guest window:
//   0..127  r0..r15 (i64)   128 rip   136 fk  144 fa  152 fb  160 fr  168 fc
//   4096..  TLB: 256 entries of {tag i64, addend i64}
//   65536.. guest window: linear = guest - BASE + WIN
// Flags are lazy: (fk kind, fa, fb, fr result, fc carry-in for inc/dec).

export const BASE = 0x400000n, WIN = 65536, WIN_SIZE = 64 << 20;
const TLB = 4096, TLB_N = 256;
const K_ADD = 1, K_SUB = 2, K_LOGIC = 3, K_INC = 4, K_DEC = 5; // fk = kind*2 + (64-bit ? 1 : 0)
const M64 = (1n << 64n) - 1n, M32 = 0xffffffffn;
const RNAMES = ['rax', 'rcx', 'rdx', 'rbx', 'rsp', 'rbp', 'rsi', 'rdi', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15'];
const ALU = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp'];

// ---------------------------------------------------------------- machine
export function makeMachine() {
  const memory = new WebAssembly.Memory({ initial: (WIN + WIN_SIZE) >> 16 });
  const m = { memory, u8: new Uint8Array(memory.buffer), dv: new DataView(memory.buffer),
    q: new BigUint64Array(memory.buffer, 0, 22), out: [], exited: null, icount: 0 };
  for (let i = 0; i < TLB_N; i++) m.dv.setBigUint64(TLB + i * 16, M64, true);
  return m;
}
const lin = (a) => { const t = a - BASE; if (t < 0n || t >= BigInt(WIN_SIZE - 16)) throw new Error('fault at 0x' + a.toString(16)); return Number(t) + WIN; };

// Static non-PIE ELF64 loader: copy PT_LOAD, zero BSS, build the stack.
export function loadElf(m, bytes) {
  const b = new Uint8Array(bytes), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv.getUint32(0) !== 0x7f454c46 || b[4] !== 2 || b[5] !== 1) throw new Error('not ELF64 LE');
  if (dv.getUint16(16, true) !== 2) throw new Error('not a static ET_EXEC');
  if (dv.getUint16(18, true) !== 62) throw new Error('not EM_X86_64');
  const entry = dv.getBigUint64(24, true), phoff = Number(dv.getBigUint64(32, true));
  const phent = dv.getUint16(54, true), phnum = dv.getUint16(56, true);
  for (let i = 0; i < phnum; i++) {
    const p = phoff + i * phent;
    if (dv.getUint32(p, true) === 3) throw new Error('dynamic ELF (PT_INTERP) not supported');
    if (dv.getUint32(p, true) !== 1) continue;
    const off = Number(dv.getBigUint64(p + 8, true)), va = dv.getBigUint64(p + 16, true);
    const fsz = Number(dv.getBigUint64(p + 32, true)), msz = Number(dv.getBigUint64(p + 40, true));
    const l = lin(va); lin(va + BigInt(msz));
    m.u8.set(b.subarray(off, off + fsz), l);
    m.u8.fill(0, l + fsz, l + msz);
  }
  // Stack at the top of the window: argc=1, argv[0], NULL, envp NULL, auxv (AT_PAGESZ, AT_RANDOM, AT_NULL).
  let sp = BASE + BigInt(WIN_SIZE) - 4096n;
  const name = sp + 64n, rnd = sp + 128n;
  m.u8.set(new TextEncoder().encode('prog\0'), lin(name));
  const words = [1n, name, 0n, 0n, 6n, 4096n, 25n, rnd, 0n, 0n];
  words.forEach((w, i) => m.dv.setBigUint64(lin(sp + BigInt(i * 8)), w, true));
  m.q.fill(0n, 0, 22);
  m.q[4] = sp; m.q[16] = entry;
  return entry;
}

// ---------------------------------------------------------------- decoder
// Returns {rip, len, next, op, w, d, s, cc, target}. Operands: {k:'r', r, hi} | {k:'m', base, idx, sc, disp} | {k:'i', v}.
export function decode(m, rip) {
  let p = rip; const rd = () => m.u8[lin(p++)];
  const s8 = () => BigInt.asIntN(8, BigInt(rd()));
  const s32 = () => { let v = 0; for (let i = 0; i < 4; i++) v |= rd() << (8 * i); return BigInt(v | 0); };
  let p66 = false, b = rd();
  for (;;) {
    if (b === 0x66) p66 = true; else if (![0x2e, 0x3e, 0x26, 0x36].includes(b)) break;
    b = rd();
  }
  if ([0xf0, 0xf2, 0xf3, 0x64, 0x65, 0x67].includes(b)) throw new Error(`prefix ${b.toString(16)} at 0x${rip.toString(16)} not in M1`);
  let rex = 0;
  if ((b & 0xf0) === 0x40) { rex = b; b = rd(); }
  const W = rex & 8, R = (rex >> 2) & 1, X = (rex >> 1) & 1, B = rex & 1;
  const w = W ? 8 : 4;
  const reg8 = (r) => (!rex && r >= 4 && r < 8) ? { k: 'r', r: r - 4, hi: true } : { k: 'r', r };
  let ripRel = null;
  const modrm = (byteOp) => {
    const x = rd(), mod = x >> 6, reg = ((x >> 3) & 7) | (R << 3), rm = x & 7;
    if (mod === 3) { const r = rm | (B << 3); return { reg, rm: byteOp ? reg8(r) : { k: 'r', r }, regop: byteOp ? reg8(reg) : { k: 'r', r: reg } }; }
    const o = { k: 'm', base: -1, idx: -1, sc: 1, disp: 0n };
    if (rm === 4) {
      const sib = rd(), ix = ((sib >> 3) & 7) | (X << 3), bs = sib & 7;
      if (ix !== 4) { o.idx = ix; o.sc = 1 << (sib >> 6); }
      if (bs === 5 && mod === 0) o.disp = s32(); else o.base = bs | (B << 3);
    } else if (rm === 5 && mod === 0) { o.disp = s32(); ripRel = o; } else o.base = rm | (B << 3);
    if (mod === 1) o.disp = s8(); else if (mod === 2) o.disp = s32();
    return { reg, rm: o, regop: byteOp ? reg8(reg) : { k: 'r', r: reg } };
  };
  const I = { rip, w };
  const imm = (v) => ({ k: 'i', v });
  if (p66 && !(b === 0x0f || b === 0x90)) throw new Error(`66 prefix at 0x${rip.toString(16)} not in M1`);
  if (b < 0x40 && (b & 7) <= 5 && (b & 7) !== 4 && ((b >> 3) & 7) !== 2 && ((b >> 3) & 7) !== 3 && (b & 6) !== 6) {
    const o = b & 7; I.op = ALU[b >> 3];
    if (o === 0 || o === 2) throw new Error(`8-bit ALU at 0x${rip.toString(16)} not in M1`);
    if (o === 5) { I.d = { k: 'r', r: 0 }; I.s = imm(s32()); }
    else { const x = modrm(false); if (o === 1) { I.d = x.rm; I.s = x.regop; } else { I.d = x.regop; I.s = x.rm; } }
  } else if (b === 0x81 || b === 0x83) {
    const x = modrm(false); I.op = ALU[x.reg & 7]; I.d = x.rm; I.s = imm(b === 0x81 ? s32() : s8());
    if (I.op === 'adc' || I.op === 'sbb') throw new Error('adc/sbb not in M1');
  } else if (b === 0x85) { const x = modrm(false); I.op = 'test'; I.d = x.rm; I.s = x.regop; }
  else if (b === 0xa9) { I.op = 'test'; I.d = { k: 'r', r: 0 }; I.s = imm(s32()); }
  else if (b === 0xf7) { const x = modrm(false); if ((x.reg & 7) !== 0) throw new Error('f7 /n not in M1'); I.op = 'test'; I.d = x.rm; I.s = imm(s32()); }
  else if (b === 0x88 || b === 0x89) { const x = modrm(b === 0x88); I.op = 'mov'; if (b === 0x88) I.w = 1; I.d = x.rm; I.s = x.regop; }
  else if (b === 0x8a || b === 0x8b) { const x = modrm(b === 0x8a); I.op = 'mov'; if (b === 0x8a) I.w = 1; I.d = x.regop; I.s = x.rm; }
  else if (b === 0x8d) { const x = modrm(false); I.op = 'lea'; I.d = x.regop; I.s = x.rm; }
  else if (b === 0xc6 || b === 0xc7) { const x = modrm(b === 0xc6); I.op = 'mov'; if (b === 0xc6) I.w = 1; I.d = x.rm; I.s = imm(b === 0xc6 ? s8() : s32()); }
  else if (b >= 0xb8 && b <= 0xbf) {
    I.op = 'mov'; I.d = { k: 'r', r: (b & 7) | (B << 3) };
    if (W) { let v = 0n; for (let i = 0; i < 8; i++) v |= BigInt(rd()) << BigInt(8 * i); I.s = imm(v); }
    else I.s = imm(BigInt.asUintN(32, s32()));
  } else if (b >= 0xb0 && b <= 0xb7) { I.op = 'mov'; I.w = 1; I.d = reg8((b & 7) | (B << 3)); I.s = imm(s8()); }
  else if (b === 0xff) {
    const x = modrm(false), n = x.reg & 7;
    if (n > 1) throw new Error(`ff /${n} not in M1`);
    I.op = n ? 'dec' : 'inc'; I.d = x.rm;
  } else if (b >= 0x50 && b <= 0x57) { I.op = 'push'; I.w = 8; I.s = { k: 'r', r: (b & 7) | (B << 3) }; }
  else if (b >= 0x58 && b <= 0x5f) { I.op = 'pop'; I.w = 8; I.d = { k: 'r', r: (b & 7) | (B << 3) }; }
  else if (b >= 0x70 && b <= 0x7f) { I.op = 'jcc'; I.cc = b & 15; I.rel = s8(); }
  else if (b === 0xeb) { I.op = 'jmp'; I.rel = s8(); }
  else if (b === 0xe9) { I.op = 'jmp'; I.rel = s32(); }
  else if (b === 0xe8) { I.op = 'call'; I.rel = s32(); }
  else if (b === 0xc3) I.op = 'ret';
  else if (b === 0x90) I.op = 'nop';
  else if (b === 0x0f) {
    const c = rd();
    if (c === 0x05) I.op = 'syscall';
    else if (c >= 0x80 && c <= 0x8f) { I.op = 'jcc'; I.cc = c & 15; I.rel = s32(); }
    else if (c === 0x1f) { modrm(false); I.op = 'nop'; }
    else throw new Error(`0f ${c.toString(16)} at 0x${rip.toString(16)} not in M1`);
  } else throw new Error(`opcode ${b.toString(16)} at 0x${rip.toString(16)} not in M1`);
  I.next = p; I.len = Number(p - rip);
  if (ripRel) { ripRel.disp += p; ripRel.abs = true; }
  if (I.rel !== undefined) I.target = BigInt.asUintN(64, p + I.rel);
  return I;
}
const ENDS = new Set(['jcc', 'jmp', 'call', 'ret', 'syscall']);

// ---------------------------------------------------------------- flags (reference, BigInt)
export function flagsOf(fk, a, b, r, fc) {
  const k = fk >> 1, sh = (fk & 1) ? 0n : 32n;
  let x = BigInt.asUintN(8, r), pf = 1n;
  while (x) { pf ^= x & 1n; x >>= 1n; }
  const af = k === K_LOGIC ? 0n : ((a ^ b ^ r) >> 4n) & 1n;
  a = (a << sh) & M64; b = (b << sh) & M64; r = (r << sh) & M64;
  const zf = r === 0n ? 1n : 0n, sf = r >> 63n;
  let cf = 0n, of = 0n;
  if (k === K_ADD) cf = r < a ? 1n : 0n; else if (k === K_SUB) cf = a < b ? 1n : 0n; else if (k === K_INC || k === K_DEC) cf = fc;
  if (k === K_ADD || k === K_INC) of = ((a ^ r) & (b ^ r)) >> 63n; else if (k === K_SUB || k === K_DEC) of = ((a ^ b) & (a ^ r)) >> 63n;
  return Number(cf | pf << 2n | af << 4n | zf << 6n | sf << 7n | of << 11n);
}
export function rflags(m) { const q = m.q; return q[17] ? flagsOf(Number(q[17]), q[18], q[19], q[20], q[21]) : 0; }
function cond(cc, f) {
  const CF = f & 1, PF = (f >> 2) & 1, ZF = (f >> 6) & 1, SF = (f >> 7) & 1, OF = (f >> 11) & 1;
  const v = [OF, CF, ZF, CF | ZF, SF, PF, SF ^ OF, ZF | (SF ^ OF)][cc >> 1];
  return (v ^ (cc & 1)) === 1;
}

// ---------------------------------------------------------------- interpreter
const icache = new Map();
function getIns(m, rip) { let i = icache.get(rip); if (!i) { i = decode(m, rip); icache.set(rip, i); } return i; }
export function resetCaches() { icache.clear(); }

function iAddr(m, o) {
  let a = o.disp;
  if (o.base >= 0) a += m.q[o.base];
  if (o.idx >= 0) a += m.q[o.idx] * BigInt(o.sc);
  return BigInt.asUintN(64, a);
}
function iRead(m, o, w) {
  if (o.k === 'i') return BigInt.asUintN(w * 8, o.v);
  if (o.k === 'r') return o.hi ? (m.q[o.r] >> 8n) & 0xffn : BigInt.asUintN(w * 8, m.q[o.r]);
  const l = lin(iAddr(m, o));
  return w === 8 ? m.dv.getBigUint64(l, true) : w === 4 ? BigInt(m.dv.getUint32(l, true)) : BigInt(m.u8[l]);
}
function iWrite(m, o, w, v) {
  if (o.k === 'r') {
    if (w === 8) m.q[o.r] = v; else if (w === 4) m.q[o.r] = v & M32;
    else if (o.hi) m.q[o.r] = (m.q[o.r] & ~0xff00n) | ((v & 0xffn) << 8n);
    else m.q[o.r] = (m.q[o.r] & ~0xffn) | (v & 0xffn);
    return;
  }
  const l = lin(iAddr(m, o));
  if (w === 8) m.dv.setBigUint64(l, v & M64, true); else if (w === 4) m.dv.setUint32(l, Number(v & M32), true); else m.u8[l] = Number(v & 0xffn);
}
function setFlags(m, kind, w, a, b, r, fc = 0n) { const q = m.q; q[17] = BigInt(kind * 2 + (w === 8 ? 1 : 0)); q[18] = a; q[19] = b; q[20] = r; q[21] = fc; }

// Run one basic block in the interpreter. Returns 'exit' or 'ok'.
export function interpBlock(m) {
  const q = m.q;
  for (;;) {
    const I = getIns(m, q[16]), w = I.w;
    m.icount++;
    q[16] = I.next;
    switch (I.op) {
      case 'mov': iWrite(m, I.d, w, iRead(m, I.s, w)); break;
      case 'lea': iWrite(m, I.d, w, iAddr(m, I.s)); break;
      case 'add': case 'sub': case 'cmp': case 'and': case 'or': case 'xor': case 'test': {
        const a = iRead(m, I.d, w), b = BigInt.asUintN(w * 8, iRead(m, I.s, w)), mk = w === 8 ? M64 : M32;
        let r, k;
        if (I.op === 'add') { r = (a + b) & mk; k = K_ADD; } else if (I.op === 'sub' || I.op === 'cmp') { r = (a - b) & mk; k = K_SUB; }
        else { r = I.op === 'xor' ? a ^ b : I.op === 'or' ? a | b : a & b; k = K_LOGIC; }
        setFlags(m, k, w, a, b, r);
        if (I.op !== 'cmp' && I.op !== 'test') iWrite(m, I.d, w, r);
        break;
      }
      case 'inc': case 'dec': {
        const cf = BigInt(rflags(m) & 1), a = iRead(m, I.d, w), mk = w === 8 ? M64 : M32;
        const r = (I.op === 'inc' ? a + 1n : a - 1n) & mk;
        setFlags(m, I.op === 'inc' ? K_INC : K_DEC, w, a, 1n, r, cf);
        iWrite(m, I.d, w, r);
        break;
      }
      case 'push': { const v = q[I.s.r]; q[4] -= 8n; m.dv.setBigUint64(lin(q[4]), v, true); break; }
      case 'pop': { const v = m.dv.getBigUint64(lin(q[4]), true); q[4] += 8n; q[I.d.r] = v; break; }
      case 'nop': break;
      case 'jcc': if (cond(I.cc, rflags(m))) q[16] = I.target; return 'ok';
      case 'jmp': q[16] = I.target; return 'ok';
      case 'call': q[4] -= 8n; m.dv.setBigUint64(lin(q[4]), I.next, true); q[16] = I.target; return 'ok';
      case 'ret': q[16] = m.dv.getBigUint64(lin(q[4]), true); q[4] += 8n; return 'ok';
      case 'syscall': return doSyscall(m);
      default: throw new Error('op ' + I.op);
    }
  }
}

// Host system calls: write (1), exit (60). syscall overwrites rcx (next rip) and r11 (rflags).
export function doSyscall(m) {
  const q = m.q;
  q[1] = q[16]; q[11] = BigInt(rflags(m) | 0x202);
  const nr = Number(q[0]);
  if (nr === 1) {
    const len = Number(q[2]), l = lin(q[6]); lin(q[6] + q[2]);
    if (q[7] === 1n || q[7] === 2n) m.out.push(new TextDecoder().decode(m.u8.slice(l, l + len)));
    q[0] = BigInt(len);
  } else if (nr === 60 || nr === 231) { m.exited = Number(q[7] & 0xffn); return 'exit'; }
  else q[0] = BigInt.asUintN(64, -38n); // ENOSYS
  return 'ok';
}

// ---------------------------------------------------------------- wasm writer
const uleb = (out, v) => { do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); };
const sleb = (out, v) => { v = BigInt(v); for (;;) { const b = Number(v & 0x7fn); v >>= 7n; if ((v === 0n && !(b & 0x40)) || (v === -1n && (b & 0x40))) { out.push(b); return; } out.push(b | 0x80); } };
const section = (out, id, body) => { out.push(id); uleb(out, body.length); out.push(...body); };
const vec = (items) => { const o = []; uleb(o, items.length); items.forEach((x) => o.push(...x)); return o; };
const str = (s) => { const o = []; uleb(o, s.length); o.push(...new TextEncoder().encode(s)); return o; };
const I32 = 0x7f, I64 = 0x7e;
// opcodes
const OP = { unreachable: 0, block: 2, loop: 3, if: 4, else: 5, end: 0x0b, br: 0x0c, br_if: 0x0d, br_table: 0x0e, ret: 0x0f, call: 0x10, drop: 0x1a, select: 0x1b,
  lget: 0x20, lset: 0x21, ltee: 0x22, i32load: 0x28, i64load: 0x29, i64load8u: 0x31, i64load32u: 0x35, i64store: 0x37, i64store8: 0x3c, i64store32: 0x3e,
  i32c: 0x41, i64c: 0x42, i32eqz: 0x45, i32eq: 0x46, i32ne: 0x47, i32lts: 0x48, i32ltu: 0x49, i32gts: 0x4a, i32gtu: 0x4b, i32les: 0x4c, i32leu: 0x4d, i32ges: 0x4e, i32geu: 0x4f,
  i64eqz: 0x50, i64eq: 0x51, i64ne: 0x52, i64lts: 0x53, i64ltu: 0x54, i64gts: 0x55, i64gtu: 0x56, i64les: 0x57, i64leu: 0x58, i64ges: 0x59, i64geu: 0x5a,
  i32add: 0x6a, i32mul: 0x6c, i32and: 0x71, i32or: 0x72, i32xor: 0x73, i32shl: 0x74, i32shru: 0x76, i32popcnt: 0x69,
  i64add: 0x7c, i64sub: 0x7d, i64mul: 0x7e, i64and: 0x83, i64or: 0x84, i64xor: 0x85, i64shl: 0x86, i64shru: 0x88, i64popcnt: 0x7b,
  wrap: 0xa7, extu: 0xad };

// Generic lazy-flags function in wasm: flags(fk, a, b, r, fc) -> rflags status bits. Mirrors flagsOf().
function flagsFuncBody() {
  const c = []; const L = { fk: 0, a: 1, b: 2, r: 3, fc: 4, k: 5, res: 6 };
  const g = (l) => c.push(OP.lget, l), s = (l) => c.push(OP.lset, l), i64 = (v) => { c.push(OP.i64c); sleb(c, v); }, i32 = (v) => { c.push(OP.i32c); sleb(c, v); };
  g(L.fk); c.push(OP.i32eqz, OP.if, 0x40); i32(0); c.push(OP.ret, OP.end); // no flag writer yet
  g(L.fk); i32(1); c.push(OP.i32shru); s(L.k);
  // pf
  g(L.r); i64(0xff); c.push(OP.i64and, OP.i64popcnt, OP.wrap); i32(1); c.push(OP.i32and); i32(1); c.push(OP.i32xor); i32(2); c.push(OP.i32shl); s(L.res);
  // af (not for logic)
  g(L.k); i32(K_LOGIC); c.push(OP.i32ne, OP.if, 0x40);
  g(L.a); g(L.b); c.push(OP.i64xor); g(L.r); c.push(OP.i64xor); i64(16); c.push(OP.i64and, OP.wrap); g(L.res); c.push(OP.i32or); s(L.res);
  c.push(OP.end);
  // 32-bit: shift operands up so bit 63 is the sign bit
  g(L.fk); i32(1); c.push(OP.i32and, OP.i32eqz, OP.if, 0x40);
  for (const l of [L.a, L.b, L.r]) { g(l); i64(32); c.push(OP.i64shl); s(l); }
  c.push(OP.end);
  g(L.r); c.push(OP.i64eqz); i32(6); c.push(OP.i32shl); g(L.res); c.push(OP.i32or); s(L.res);
  g(L.r); i64(63); c.push(OP.i64shru, OP.wrap); i32(7); c.push(OP.i32shl); g(L.res); c.push(OP.i32or); s(L.res);
  // cf
  g(L.k); i32(K_ADD); c.push(OP.i32eq, OP.if, 0x40); g(L.r); g(L.a); c.push(OP.i64ltu); g(L.res); c.push(OP.i32or); s(L.res); c.push(OP.end);
  g(L.k); i32(K_SUB); c.push(OP.i32eq, OP.if, 0x40); g(L.a); g(L.b); c.push(OP.i64ltu); g(L.res); c.push(OP.i32or); s(L.res); c.push(OP.end);
  g(L.k); i32(K_INC); c.push(OP.i32ges, OP.if, 0x40); g(L.fc); c.push(OP.wrap); g(L.res); c.push(OP.i32or); s(L.res); c.push(OP.end);
  // of
  g(L.k); i32(K_ADD); c.push(OP.i32eq); g(L.k); i32(K_INC); c.push(OP.i32eq, OP.i32or, OP.if, 0x40);
  g(L.a); g(L.r); c.push(OP.i64xor); g(L.b); g(L.r); c.push(OP.i64xor, OP.i64and); i64(63); c.push(OP.i64shru, OP.wrap); i32(11); c.push(OP.i32shl); g(L.res); c.push(OP.i32or); s(L.res);
  c.push(OP.end);
  g(L.k); i32(K_SUB); c.push(OP.i32eq); g(L.k); i32(K_DEC); c.push(OP.i32eq, OP.i32or, OP.if, 0x40);
  g(L.a); g(L.b); c.push(OP.i64xor); g(L.a); g(L.r); c.push(OP.i64xor, OP.i64and); i64(63); c.push(OP.i64shru, OP.wrap); i32(11); c.push(OP.i32shl); g(L.res); c.push(OP.i32or); s(L.res);
  c.push(OP.end);
  g(L.res); c.push(OP.end);
  const body = [...vec([[2, I32]]), ...c]; // locals k, res (i32)
  return body;
}

// ---------------------------------------------------------------- JIT
// A region = all hot blocks in one wasm function: loop { br_table over block index }.
// Registers live in wasm locals; flags are lazy locals; a flag writer is emitted only if a later read can see it.
const LF = { fk: 17, fa: 18, fb: 19, fr: 20, fc: 21 }; // locals 1..16 = regs (param 0 = entry index)
const RL = (r) => 1 + r;

export function compileRegion(m, starts, tlbMode) {
  const blocks = starts.map((s) => { const list = []; let rip = s; for (;;) { const I = getIns(m, rip); list.push(I); if (ENDS.has(I.op) || list.length >= 64) break; rip = I.next; } return list; });
  const index = new Map(starts.map((s, i) => [s, i]));
  const N = blocks.length;
  let nextLocal = 22; const temps64 = [], temps32 = [];
  const localsDecl = []; // after fixed: i64 temps then i32 temps
  let u64 = 0, u32 = 0; // temps are reused per instruction
  const t64 = () => { if (u64 === temps64.length) temps64.push({ k: I64 }); return temps64[u64++]; };
  const t32 = () => { if (u32 === temps32.length) temps32.push({ k: I32 }); return temps32[u32++]; };
  // fixed locals: 0 param idx(i32); 1..16 regs i64; 17 fk i32; 18-20 fa fb fr i64; 21 fc i64; then temps
  const c = [];
  const pending = []; // patch temp local indices after allocation
  const g = (l) => { c.push(OP.lget); if (typeof l === 'object') { pending.push([c.length, l]); c.push(0); } else uleb(c, l); };
  const s = (l) => { c.push(OP.lset); if (typeof l === 'object') { pending.push([c.length, l]); c.push(0); } else uleb(c, l); };
  const i64 = (v) => { c.push(OP.i64c); sleb(c, BigInt.asIntN(64, BigInt(v))); };
  const i32 = (v) => { c.push(OP.i32c); sleb(c, v); };
  const ld = (w) => c.push(w === 8 ? OP.i64load : w === 4 ? OP.i64load32u : OP.i64load8u, w === 8 ? 3 : w === 4 ? 2 : 0);
  const st = (w) => c.push(w === 8 ? OP.i64store : w === 4 ? OP.i64store32 : OP.i64store8, w === 8 ? 3 : w === 4 ? 2 : 0);
  let depth = 0; // extra nesting inside a block's code
  const FLAGFN = 1; // function index of flags(); index 0 is the import tlbfill
  const RUN = 2;

  // push guest address of memory operand (i64)
  const addr = (o) => {
    if (o.abs || o.base < 0) { i64(o.disp); if (o.base < 0 && o.idx < 0) return; }
    else { g(RL(o.base)); if (o.disp) { i64(o.disp); c.push(OP.i64add); } }
    if (o.idx >= 0) { g(RL(o.idx)); if (o.sc > 1) { i64(o.sc); c.push(OP.i64mul); } c.push(OP.i64add); }
    if (o.abs && o.base >= 0) throw new Error('bad operand');
  };
  // push linear i32 address for guest address on stack; offset immediate returned for the access
  const linear = (w) => {
    if (!tlbMode) {
      const t = t64(); i64(BASE); c.push(OP.i64sub); s(t);
      g(t); i64(WIN_SIZE - 16); c.push(OP.i64geu, OP.if, 0x40, OP.unreachable, OP.end);
      g(t); c.push(OP.wrap); return WIN;
    }
    const A = t64(), E = t32();
    s(A);
    g(A); i64(12); c.push(OP.i64shru); i64(TLB_N - 1); c.push(OP.i64and, OP.wrap); i32(4); c.push(OP.i32shl); s(E);
    g(E); c.push(OP.i64load, 3); uleb(c, TLB);
    g(A); i64(12); c.push(OP.i64shru, OP.i64eq);
    g(A); i64(0xfff); c.push(OP.i64and); i64(4096 - w); c.push(OP.i64leu, OP.i32and);
    c.push(OP.if, I32);
    g(A); g(E); c.push(OP.i64load, 3); uleb(c, TLB + 8); c.push(OP.i64add, OP.wrap);
    c.push(OP.else); g(A); c.push(OP.call, 0); c.push(OP.end);
    return 0;
  };
  const memOp = (o, w, kind, valLocal) => { // kind 'ld' pushes value; 'st' stores valLocal
    addr(o); const off = linear(w);
    if (kind === 'ld') { ld(w); uleb(c, off); } else { g(valLocal); st(w); uleb(c, off); }
  };
  const read = (o, w) => { // push i64 value
    if (o.k === 'i') { i64(BigInt.asUintN(w * 8, o.v)); return; }
    if (o.k === 'r') { g(RL(o.r)); if (o.hi) { i64(8); c.push(OP.i64shru); } if (w === 1 || o.hi) { i64(0xff); c.push(OP.i64and); } else if (w === 4) { i64(0xffffffff); c.push(OP.i64and); } return; }
    memOp(o, w, 'ld');
  };
  const write = (o, w, vl) => { // vl = local holding value
    if (o.k === 'r') {
      if (w === 8) { g(vl); s(RL(o.r)); }
      else if (w === 4) { g(vl); i64(0xffffffff); c.push(OP.i64and); s(RL(o.r)); }
      else { const sh = o.hi ? 8 : 0; g(RL(o.r)); i64(~(0xff << sh)); c.push(OP.i64and); g(vl); i64(0xff); c.push(OP.i64and); if (sh) { i64(8); c.push(OP.i64shl); } c.push(OP.i64or); s(RL(o.r)); }
      return;
    }
    memOp(o, w, 'st', vl);
  };
  const flagsNow = () => { g(LF.fk); g(LF.fa); g(LF.fb); g(LF.fr); g(LF.fc); c.push(OP.call, FLAGFN); };
  // condition (i32) from flags; static fast path when the writer kind is known in this block
  const condExpr = (cc, known) => {
    const base = cc >> 1, neg = cc & 1;
    if (known && known.kind === K_SUB && [1, 2, 3, 6, 7].includes(base)) {
      const w32 = known.w !== 8;
      g(LF.fa); if (w32) c.push(OP.wrap); g(LF.fb); if (w32) c.push(OP.wrap);
      const tbl = { 1: ['ltu', 'geu'], 2: ['eq', 'ne'], 3: ['leu', 'gtu'], 6: ['lts', 'ges'], 7: ['les', 'gts'] }[base][neg];
      c.push(OP[(w32 ? 'i32' : 'i64') + tbl]); return;
    }
    if (known && base === 2) { g(LF.fr); if (known.w !== 8) c.push(OP.wrap); c.push(known.w !== 8 ? OP.i32eqz : OP.i64eqz); if (neg) c.push(OP.i32eqz); return; }
    const f = t32(); flagsNow(); s(f);
    const bit = (n) => { g(f); i32(n); c.push(OP.i32shru); i32(1); c.push(OP.i32and); };
    if (base === 0) bit(11); else if (base === 1) bit(0); else if (base === 2) bit(6);
    else if (base === 3) { bit(0); bit(6); c.push(OP.i32or); } else if (base === 4) bit(7); else if (base === 5) bit(2);
    else if (base === 6) { bit(7); bit(11); c.push(OP.i32xor); } else { bit(6); bit(7); bit(11); c.push(OP.i32xor, OP.i32or); }
    if (neg) c.push(OP.i32eqz);
  };
  const depthL = (k) => (N - 1 - k) + 1 + depth; // branch depth to the dispatch loop from block k
  const depthX = (k) => (N - 1 - k) + depth;     // branch depth to the exit block
  const NRIP = t64(), REASON = t32(); const base64 = u64, base32 = u32;
  const goStatic = (k, target) => {
    if (index.has(target)) { i32(index.get(target)); s(0); c.push(OP.br); uleb(c, depthL(k)); }
    else { i64(target); s(NRIP); i32(0); s(REASON); c.push(OP.br); uleb(c, depthX(k)); }
  };
  const goDynamic = (k, tl) => {
    for (const [st0, j] of index) { g(tl); i64(st0); c.push(OP.i64eq, OP.if, 0x40); depth++; i32(j); s(0); c.push(OP.br); uleb(c, depthL(k)); depth--; c.push(OP.end); }
    g(tl); s(NRIP); i32(0); s(REASON); c.push(OP.br); uleb(c, depthX(k));
  };

  // prologue: load regs and flags
  for (let r = 0; r < 16; r++) { i32(0); c.push(OP.i64load, 3); uleb(c, r * 8); s(RL(r)); }
  i32(0); c.push(OP.i64load, 3); uleb(c, 136); c.push(OP.wrap); s(LF.fk);
  for (const [l, off] of [[LF.fa, 144], [LF.fb, 152], [LF.fr, 160], [LF.fc, 168]]) { i32(0); c.push(OP.i64load, 3); uleb(c, off); s(l); }
  c.push(OP.loop, 0x40, OP.block, 0x40);
  for (let k = 0; k < N; k++) c.push(OP.block, 0x40);
  g(0); c.push(OP.br_table); uleb(c, N); for (let k = 0; k < N; k++) uleb(c, k); uleb(c, N);
  for (let k = 0; k < N; k++) {
    c.push(OP.end);
    const list = blocks[k];
    // flag liveness: which writers must set the lazy state, and whether an inc/dec needs carry-in
    const need = new Array(list.length).fill(false), needCf = new Array(list.length).fill(false);
    let liveAll = true, liveCf = true;
    for (let i = list.length - 1; i >= 0; i--) {
      const op = list[i].op;
      if (op === 'jcc' || op === 'syscall') { liveAll = true; liveCf = true; }
      else if (['add', 'sub', 'cmp', 'and', 'or', 'xor', 'test'].includes(op)) { need[i] = liveAll || liveCf; liveAll = false; liveCf = false; }
      else if (op === 'inc' || op === 'dec') { need[i] = liveAll || liveCf; needCf[i] = need[i]; liveAll = false; /* liveCf unchanged */ if (need[i]) liveCf = true; }
    }
    let known = null; // writer kind known statically in this block
    for (let i = 0; i < list.length; i++) {
      const I = list[i], w = I.w;
      u64 = base64; u32 = base32;
      switch (I.op) {
        case 'mov': { const v = t64(); read(I.s, w); s(v); write(I.d, w, v); break; }
        case 'lea': { const v = t64(); addr(I.s); s(v); write(I.d, w, v); break; }
        case 'nop': break;
        case 'add': case 'sub': case 'cmp': case 'and': case 'or': case 'xor': case 'test': {
          const a = t64(), b = t64(), r = t64();
          read(I.d, w); s(a); read(I.s, w); s(b);
          g(a); g(b); c.push(OP[{ add: 'i64add', sub: 'i64sub', cmp: 'i64sub', and: 'i64and', or: 'i64or', xor: 'i64xor', test: 'i64and' }[I.op]]);
          if (w === 4) { i64(0xffffffff); c.push(OP.i64and); }
          s(r);
          const kind = I.op === 'add' ? K_ADD : (I.op === 'sub' || I.op === 'cmp') ? K_SUB : K_LOGIC;
          if (need[i]) { i32(kind * 2 + (w === 8 ? 1 : 0)); s(LF.fk); g(a); s(LF.fa); g(b); s(LF.fb); g(r); s(LF.fr); known = { kind, w }; }
          if (I.op !== 'cmp' && I.op !== 'test') write(I.d, w, r);
          break;
        }
        case 'inc': case 'dec': {
          const a = t64(), r = t64();
          if (needCf[i]) {
            if (known && known.kind === K_SUB) { g(LF.fa); g(LF.fb); if (known.w !== 8) { const x = () => { i64(0xffffffff); c.push(OP.i64and); }; x(); } c.push(OP.i64ltu, OP.extu); }
            else { flagsNow(); i32(1); c.push(OP.i32and, OP.extu); }
            s(LF.fc);
          }
          read(I.d, w); s(a); g(a); i64(1); c.push(I.op === 'inc' ? OP.i64add : OP.i64sub); if (w === 4) { i64(0xffffffff); c.push(OP.i64and); } s(r);
          if (need[i]) { const kind = I.op === 'inc' ? K_INC : K_DEC; i32(kind * 2 + (w === 8 ? 1 : 0)); s(LF.fk); g(a); s(LF.fa); i64(1); s(LF.fb); g(r); s(LF.fr); known = { kind, w }; }
          write(I.d, w, r);
          break;
        }
        case 'push': { const v = t64(); g(RL(I.s.r)); s(v); g(RL(4)); i64(8); c.push(OP.i64sub); s(RL(4)); memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'st', v); break; }
        case 'pop': { const v = t64(); memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'ld'); s(v); g(RL(4)); i64(8); c.push(OP.i64add); s(RL(4)); g(v); s(RL(I.d.r)); break; }
        case 'jcc':
          condExpr(I.cc, known); c.push(OP.if, 0x40); depth++; goStatic(k, I.target); depth--; c.push(OP.end);
          goStatic(k, I.next); break;
        case 'jmp': goStatic(k, I.target); break;
        case 'call': { const v = t64(); i64(I.next); s(v); g(RL(4)); i64(8); c.push(OP.i64sub); s(RL(4)); memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'st', v); goStatic(k, I.target); break; }
        case 'ret': { const v = t64(); memOp({ k: 'm', base: 4, idx: -1, sc: 1, disp: 0n }, 8, 'ld'); s(v); g(RL(4)); i64(8); c.push(OP.i64add); s(RL(4)); goDynamic(k, v); break; }
        case 'syscall': i64(I.next); s(NRIP); i32(1); s(REASON); c.push(OP.br); uleb(c, depthX(k)); break;
        default: throw new Error('jit op ' + I.op);
      }
      if (i === list.length - 1 && !ENDS.has(I.op)) goStatic(k, I.next);
    }
  }
  c.push(OP.end); // exit block
  // epilogue: store regs, rip, flags; return reason
  for (let r = 0; r < 16; r++) { i32(0); g(RL(r)); c.push(OP.i64store, 3); uleb(c, r * 8); }
  i32(0); g(NRIP); c.push(OP.i64store, 3); uleb(c, 128);
  i32(0); g(LF.fk); c.push(OP.extu, OP.i64store, 3); uleb(c, 136);
  for (const [l, off] of [[LF.fa, 144], [LF.fb, 152], [LF.fr, 160], [LF.fc, 168]]) { i32(0); g(l); c.push(OP.i64store, 3); uleb(c, off); }
  g(REASON); c.push(OP.ret, OP.end); // end loop
  c.push(OP.unreachable, OP.end); // end func
  // allocate temps: i64 after 21, then i32
  let li = 22; for (const t of temps64) t.i = li++; for (const t of temps32) t.i = li++;
  for (const [pos, l] of pending) c[pos] = l.i; // all < 128? check below
  if (li > 127) throw new Error('too many locals for 1-byte patch');
  // fk is local 17 but declared i64-range: declare locals as runs: 16 i64 (1..16), 1 i32 (17), 4 i64 (18..21), temps
  const locals = vec([[16, I64], [1, I32], [4, I64], ...(temps64.length ? [[temps64.length, I64]] : []), ...(temps32.length ? [[temps32.length, I32]] : [])].map(([n, t]) => { const o = []; uleb(o, n); o.push(t); return o; }));
  const runBody = [...locals, ...c];
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  section(out, 1, vec([[0x60, 1, I64, 1, I32], [0x60, 5, I32, I64, I64, I64, I64, 1, I32], [0x60, 1, I32, 1, I32]]));
  section(out, 2, vec([[...str('e'), ...str('tlbfill'), 0, 0], [...str('e'), ...str('mem'), 2, 0, ...(() => { const o = []; uleb(o, (WIN + WIN_SIZE) >> 16); return o; })()]]));
  section(out, 3, vec([[1], [2]]));
  section(out, 7, vec([[...str('run'), 0, RUN]]));
  const fb = flagsFuncBody(), rb = runBody;
  const code = vec([[...(() => { const o = []; uleb(o, fb.length); return o; })(), ...fb], [...(() => { const o = []; uleb(o, rb.length); return o; })(), ...rb]]);
  section(out, 10, code);
  const bytes = new Uint8Array(out);
  const mod = new WebAssembly.Module(bytes);
  const inst = new WebAssembly.Instance(mod, { e: { mem: m.memory, tlbfill: (a) => tlbFill(m, a) } });
  return { run: inst.exports.run, index, size: bytes.length };
}

// TLB slow path: fill the entry for a guest address and return its linear address.
function tlbFill(m, a) {
  a = BigInt.asUintN(64, a);
  const l = lin(a), page = a >> 12n, e = TLB + Number(page & BigInt(TLB_N - 1)) * 16;
  m.dv.setBigUint64(e, page, true);
  m.dv.setBigInt64(e + 8, BigInt(WIN) - BASE, true);
  m.tlbMiss = (m.tlbMiss || 0) + 1;
  return l;
}

// ---------------------------------------------------------------- driver
// mode: 'interp' | 'jit'. Hot blocks (entered HOT times) are compiled into one region.
export function run(m, { mode = 'jit', tlb = false, hot = 50, log = () => {} } = {}) {
  const q = m.q, counts = new Map(); let region = null, compiles = 0, jitMs = 0;
  while (m.exited === null) {
    const rip = q[16];
    if (region && region.index.has(rip)) {
      const reason = region.run(region.index.get(rip));
      if (reason === 1) { q[16] = q[16]; if (doSyscall(m) === 'exit') break; }
      continue;
    }
    if (mode === 'jit') {
      const n = (counts.get(rip) || 0) + 1; counts.set(rip, n);
      if (n === hot) {
        const t0 = performance.now();
        const starts = [...counts.keys()].filter((r) => counts.get(r) >= 2 || r === rip);
        region = compileRegion(m, starts, tlb); compiles++;
        jitMs += performance.now() - t0;
        log(`compiled region #${compiles}: ${starts.length} blocks, ${region.size} bytes, ${(performance.now() - t0).toFixed(1)} ms`);
        continue;
      }
    }
    if (interpBlock(m) === 'exit') break;
  }
  return { compiles, jitMs };
}

export function regsOf(m) {
  const o = {}; RNAMES.forEach((n, i) => { o[n] = m.q[i].toString(16); });
  o.rip = m.q[16].toString(16); o.flags = rflags(m).toString(16);
  return o;
}
