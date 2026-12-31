// What: the reference interpreter: guest memory access, the instruction cache, interpBlock and step..step4 (one case per op).
// Next: cpu/sse.mjs for SSE ops, os/syscalls.mjs for syscall; the JIT (jit/region.mjs) must give the same results as this.
// MIT, clean room: written from docs/X86-JIT-SPEC.md and the public Intel/AMD manuals.

import {
  K_ADC,
  K_ADD,
  K_DEC,
  K_INC,
  K_LOGIC,
  K_SAR,
  K_SBB,
  K_SHL,
  K_SHR,
  K_SUB,
  M64,
  MASK,
  XMM,
} from './consts.mjs?v=3';
import { decode } from './decode.mjs?v=13';
import { cond, rflags, setExpl, setFlags, szp } from './flags.mjs?v=3';
import { lin } from './machine.mjs?v=5';
import { sse } from './sse.mjs?v=31';
import { fpstate, Q_DF } from './fpstate.mjs?v=29';
import { x87 } from './x87.mjs?v=28';
import { doSyscall } from '../os/syscalls.mjs?v=31';

// ---------------------------------------------------------------- interpreter
// X86-RUNLOOP: keyed by Number(rip): guest code addresses are below 2^53 (exact), and a BigInt key cost ~0.25 us per
// lookup (hashing; python3 start-up: ~0.5 s of 4 [Node]). A rip of 2^53 or more cannot decode (outside the window).
const icache = new Map();
export function getIns(m, rip) {
  const k = Number(rip);
  let i = icache.get(k);
  if (!i) {
    i = decode(m, rip);
    icache.set(k, i);
  }
  return i;
}
export function resetCaches() {
  icache.clear();
}

// lea passes noSeg: an effective address never includes the fs/gs base (only memory accesses add it)
export function iAddr(m, o, noSeg) {
  let a = o.disp;
  if (o.base >= 0) a += m.q[o.base];
  if (o.idx >= 0) a += m.q[o.idx] * BigInt(o.sc);
  if (o.a32) a = BigInt.asUintN(32, a);
  if (o.seg && !noSeg) a += m.q[o.seg];
  return BigInt.asUintN(64, a);
}
// X86-BRIDGE-SHM: a machine with shared maps (Wine mode, os/shm.mjs) reads and writes them in the page's pool
const shRead = (m, a, w) => {
  const b = m.shm.ops.get(m, a, w);
  if (!b) return null;
  const d = new DataView(b.buffer);
  return w === 8
    ? d.getBigUint64(0, true)
    : w === 4
      ? BigInt(d.getUint32(0, true))
      : w === 2
        ? BigInt(d.getUint16(0, true))
        : BigInt(b[0]);
};
const shWrite = (m, a, w, v) => {
  const b = new Uint8Array(w);
  for (let i = 0; i < w; i++) b[i] = Number((v >> BigInt(8 * i)) & 0xffn);
  return m.shm.ops.put(m, a, b);
};
export const mget = (m, a, w) => {
  if (m.shm) {
    const v = shRead(m, a, w);
    if (v !== null) return v;
  }
  const l = lin(a);
  return w === 8
    ? m.dv.getBigUint64(l, true)
    : w === 4
      ? BigInt(m.dv.getUint32(l, true))
      : w === 2
        ? BigInt(m.dv.getUint16(l, true))
        : BigInt(m.u8[l]);
};
export const mset = (m, a, w, v) => {
  if (m.shm && shWrite(m, a, w, v)) return;
  const l = lin(a);
  if (w === 8) m.dv.setBigUint64(l, v & M64, true);
  else if (w === 4) m.dv.setUint32(l, Number(v & 0xffffffffn), true);
  else if (w === 2) m.dv.setUint16(l, Number(v & 0xffffn), true);
  else m.u8[l] = Number(v & 0xffn);
};
export function iRead(m, o, w) {
  if (o.k === 'i') return BigInt.asUintN(w * 8, o.v);
  if (o.k === 'r') return o.hi ? (m.q[o.r] >> 8n) & 0xffn : m.q[o.r] & MASK[w];
  if (o.k === 'x') return m.dv.getBigUint64(XMM + o.r * 16, true) & MASK[w];
  return mget(m, iAddr(m, o), w);
}
export function iWrite(m, o, w, v) {
  v &= MASK[w];
  if (o.k === 'r') {
    if (w === 8 || w === 4) m.q[o.r] = v;
    else if (o.hi) m.q[o.r] = (m.q[o.r] & ~0xff00n) | (v << 8n);
    else m.q[o.r] = (m.q[o.r] & ~MASK[w]) | v;
    return;
  }
  mset(m, iAddr(m, o), w, v);
}
export const sx = (v, w) => BigInt.asIntN(w * 8, v);
const push = (m, v) => {
  m.q[4] -= 8n;
  mset(m, m.q[4], 8, v);
};
const pop = (m) => {
  const v = mget(m, m.q[4], 8);
  m.q[4] += 8n;
  return v;
};
// 16-byte xmm/memory access
export const xget = (m, o) => {
  if (o.k === 'x') return m.u8.slice(XMM + o.r * 16, XMM + o.r * 16 + 16);
  const sb = m.shm && m.shm.ops.get(m, iAddr(m, o), 16);
  if (sb) return sb;
  const l = lin(iAddr(m, o));
  lin(iAddr(m, o) + 15n);
  return m.u8.slice(l, l + 16);
};
export const xset = (m, o, v) => {
  if (o.k === 'x') m.u8.set(v, XMM + o.r * 16);
  else {
    const a = iAddr(m, o);
    if (m.shm && m.shm.ops.put(m, a, v)) return;
    lin(a + 15n);
    m.u8.set(v, lin(a));
  }
};

// Run one basic block in the interpreter. Returns 'exit' or 'ok'. X86-STEAM-RIP: a block also ends after 4096
// instructions, so a jump into data (zeros decode as "add [rax],al" with no branch) comes back to the run loop.
export function interpBlock(m) {
  const q = m.q;
  for (let n = 0; ; n++) {
    if (n === 4096) return 'ok';
    const I = getIns(m, q[16]);
    m.icount++;
    if (m.steplog) {
      if (m.steplog.n-- <= 0) throw new Error('steplog done');
      const f = rflags(m) | 0x202;
      m.steplog.out.push(
        [
          q[16],
          q[0],
          q[1],
          q[2],
          q[3],
          q[4],
          q[5],
          q[6],
          q[7],
          q[8],
          q[9],
          q[10],
          q[11],
          q[12],
          q[13],
          q[14],
          q[15],
          BigInt(f),
        ]
          .map((x) => x.toString(16))
          .join(' '),
      );
    }
    if (m.trace) {
      m.trace.push(q[16]);
      if (m.trace.length > 4000) m.trace.splice(0, 2000);
    }
    if (m.prof) m.ops.set(I.op + (I.sop ? ':' + I.sop : ''), (m.ops.get(I.op + (I.sop ? ':' + I.sop : '')) || 0) + 1);
    q[16] = I.next;
    const r = step(m, I);
    if (r) return r;
  }
}

function step(m, I) {
  const q = m.q,
    w = I.w;
  switch (I.op) {
    case 'mov':
      iWrite(m, I.d, w, iRead(m, I.s, w));
      return;
    case 'movzx':
      iWrite(m, I.d, w, iRead(m, I.s, I.sw));
      return;
    case 'movsx':
      iWrite(m, I.d, w, BigInt.asUintN(64, sx(iRead(m, I.s, I.sw), I.sw)));
      return;
    case 'lea':
      iWrite(m, I.d, w, iAddr(m, I.s, true));
      return;
    case 'add':
    case 'sub':
    case 'cmp':
    case 'and':
    case 'or':
    case 'xor':
    case 'test': {
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w),
        mk = MASK[w];
      let r, k;
      if (I.op === 'add') {
        r = (a + b) & mk;
        k = K_ADD;
      } else if (I.op === 'sub' || I.op === 'cmp') {
        r = (a - b) & mk;
        k = K_SUB;
      } else {
        r = I.op === 'xor' ? a ^ b : I.op === 'or' ? a | b : a & b;
        k = K_LOGIC;
      }
      setFlags(m, k, w, a, b, r);
      if (I.op !== 'cmp' && I.op !== 'test') iWrite(m, I.d, w, r);
      return;
    }
    case 'adc':
    case 'sbb': {
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w),
        c = BigInt(rflags(m) & 1),
        mk = MASK[w],
        sh = BigInt(w * 8 - 1);
      let r, cf, of;
      r = (I.op === 'adc' ? a + b + c : a - b - c) & mk;
      setFlags(m, I.op === 'adc' ? K_ADC : K_SBB, w, a, b, r, c);
      iWrite(m, I.d, w, r);
      return;
    }
    case 'inc':
    case 'dec': {
      const cf = BigInt(rflags(m) & 1),
        a = iRead(m, I.d, w);
      const r = (I.op === 'inc' ? a + 1n : a - 1n) & MASK[w];
      setFlags(m, I.op === 'inc' ? K_INC : K_DEC, w, a, 1n, r, cf);
      iWrite(m, I.d, w, r);
      return;
    }
    case 'neg': {
      const a = iRead(m, I.d, w),
        r = -a & MASK[w];
      setFlags(m, K_SUB, w, 0n, a, r);
      iWrite(m, I.d, w, r);
      return;
    }
    case 'not':
      iWrite(m, I.d, w, ~iRead(m, I.d, w));
      return;
    case 'xchg': {
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w);
      iWrite(m, I.d, w, b);
      iWrite(m, I.s, w, a);
      return;
    }
    case 'cmpxchg': {
      const acc = q[0] & MASK[w],
        d = iRead(m, I.d, w);
      setFlags(m, K_SUB, w, acc, d, (acc - d) & MASK[w]);
      if (acc === d) iWrite(m, I.d, w, iRead(m, I.s, w));
      else iWrite(m, { k: 'r', r: 0 }, w, d);
      return;
    }
    default:
      return step2(m, I);
  }
}

function step2(m, I) {
  const q = m.q,
    w = I.w;
  switch (I.op) {
    case 'xadd': {
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w),
        r = (a + b) & MASK[w];
      setFlags(m, K_ADD, w, a, b, r);
      iWrite(m, I.s, w, a);
      iWrite(m, I.d, w, r);
      return;
    }
    case 'bswap': {
      let v = iRead(m, I.d, w),
        r = 0n;
      for (let i = 0; i < w; i++) {
        r = (r << 8n) | (v & 0xffn);
        v >>= 8n;
      }
      iWrite(m, I.d, w, r);
      return;
    }
    case 'cext': {
      // cbw/cwde/cdqe
      const h = w / 2;
      iWrite(m, { k: 'r', r: 0 }, w, BigInt.asUintN(64, sx(q[0] & MASK[h], h)));
      return;
    }
    case 'cwdq': {
      const s = sx(q[0] & MASK[w], w) < 0n;
      iWrite(m, { k: 'r', r: 2 }, w, s ? M64 : 0n);
      return;
    }
    case 'cmov': {
      const v = iRead(m, I.s, w);
      if (cond(I.cc, rflags(m))) iWrite(m, I.d, w, v);
      else if (w === 4) iWrite(m, I.d, 4, q[I.d.r]);
      return;
    }
    case 'setcc':
      iWrite(m, I.d, 1, cond(I.cc, rflags(m)) ? 1n : 0n);
      return;
    case 'rol':
    case 'ror':
    case 'rcl':
    case 'rcr':
    case 'shl':
    case 'shr':
    case 'sar':
      return shift(m, I);
    case 'shld':
    case 'shrd': {
      const bits = BigInt(w * 8),
        cnt = iRead(m, I.s2, 1) & (w === 8 ? 63n : 31n);
      if (!cnt) {
        if (w === 4 && I.d.k === 'r') q[I.d.r] &= 0xffffffffn;
        return;
      }
      const a = iRead(m, I.d, w),
        b = iRead(m, I.s, w),
        mk = MASK[w];
      let r, cf;
      if (I.op === 'shld') {
        r = ((a << cnt) | (b >> (bits - cnt))) & mk;
        cf = (a >> (bits - cnt)) & 1n;
      } else {
        r = ((a >> cnt) | (b << (bits - cnt))) & mk;
        cf = (a >> (cnt - 1n)) & 1n;
      }
      const of = ((r ^ a) >> (bits - 1n)) & 1n;
      setExpl(m, Number(cf) | szp(r, w) | (Number(of) << 11));
      iWrite(m, I.d, w, r);
      return;
    }
    case 'mul1':
    case 'imul1': {
      const a = q[0] & MASK[w],
        b = iRead(m, I.d, w),
        bits = BigInt(w * 8);
      const p = I.op === 'mul1' ? a * b : sx(a, w) * sx(b, w);
      const lo = p & MASK[w],
        hi = (p >> bits) & MASK[w];
      const over = I.op === 'mul1' ? hi !== 0n : sx(lo, w) !== p;
      if (w === 1) q[0] = (q[0] & ~0xffffn) | (p & 0xffffn);
      else {
        iWrite(m, { k: 'r', r: 0 }, w, lo);
        iWrite(m, { k: 'r', r: 2 }, w, hi);
      }
      setExpl(m, (over ? 0x801 : 0) | szp(lo, w));
      return;
    }
    default:
      return step3(m, I);
  }
}

function step3(m, I) {
  const q = m.q,
    w = I.w;
  switch (I.op) {
    case 'imul2':
    case 'imul3': {
      const a = sx(iRead(m, I.op === 'imul2' ? I.d : I.s, w), w),
        b = sx(iRead(m, I.op === 'imul2' ? I.s : I.s2, w), w);
      const p = a * b,
        lo = BigInt.asUintN(w * 8, p);
      setExpl(m, (sx(lo, w) !== p ? 0x801 : 0) | szp(lo, w));
      iWrite(m, I.d, w, lo);
      return;
    }
    case 'div':
    case 'idiv': {
      const bits = BigInt(w * 8),
        d = iRead(m, I.d, w);
      let n = w === 1 ? q[0] & 0xffffn : ((q[2] & MASK[w]) << bits) | (q[0] & MASK[w]);
      if (d === 0n) throw new Error('#DE divide by zero at 0x' + I.rip.toString(16));
      let qq, rr;
      if (I.op === 'div') {
        qq = n / d;
        rr = n % d;
        if (qq > MASK[w]) throw new Error('#DE overflow');
      } else {
        n = BigInt.asIntN(w * 16, n);
        const dd = sx(d, w);
        qq = n / dd;
        rr = n % dd;
        if (qq !== sx(BigInt.asUintN(w * 8, qq), w)) throw new Error('#DE overflow');
      }
      if (w === 1) q[0] = (q[0] & ~0xffffn) | ((BigInt.asUintN(8, rr) << 8n) | BigInt.asUintN(8, qq));
      else {
        iWrite(m, { k: 'r', r: 0 }, w, BigInt.asUintN(64, qq));
        iWrite(m, { k: 'r', r: 2 }, w, BigInt.asUintN(64, rr));
      }
      return;
    }
    case 'bt':
    case 'bts':
    case 'btr':
    case 'btc': {
      let bit,
        o = I.d;
      if (I.s.k === 'i') bit = iRead(m, I.s, 1) & BigInt(w * 8 - 1);
      else if (o.k === 'm') {
        // register bit offset may address outside the operand
        const off = sx(iRead(m, I.s, w), w),
          byteOff = (off >> 3n) & ~BigInt(w - 1);
        o = { ...o, disp: o.disp + byteOff };
        bit = off & BigInt(w * 8 - 1);
      } else bit = iRead(m, I.s, w) & BigInt(w * 8 - 1);
      const v = iRead(m, o, w),
        cf = (v >> bit) & 1n,
        f = rflags(m) & ~1;
      setExpl(m, f | Number(cf));
      if (I.op === 'bts') iWrite(m, o, w, v | (1n << bit));
      else if (I.op === 'btr') iWrite(m, o, w, v & ~(1n << bit));
      else if (I.op === 'btc') iWrite(m, o, w, v ^ (1n << bit));
      return;
    }
    case 'bsf':
    case 'bsr': {
      const v = iRead(m, I.s, w),
        f = rflags(m) & ~0x40;
      if (v === 0n) {
        setExpl(m, f | 0x40);
        return;
      }
      let n = 0n;
      if (I.op === 'bsf') {
        while (!((v >> n) & 1n)) n++;
      } else {
        n = BigInt(v.toString(2).length - 1);
      }
      setExpl(m, f);
      iWrite(m, I.d, w, n);
      return;
    }
    case 'push':
      push(m, I.s.k === 'i' ? BigInt.asUintN(64, I.s.v) : iRead(m, I.s, 8));
      return;
    case 'pop': {
      const v = pop(m);
      iWrite(m, I.d, 8, v);
      return;
    }
    default:
      return step4(m, I);
  }
}

function step4(m, I) {
  const q = m.q,
    w = I.w;
  switch (I.op) {
    case 'leave':
      q[4] = q[5];
      q[5] = pop(m);
      return;
    case 'pushf':
    case 'popf':
    case 'cld':
    case 'std':
      return flagOp(m, I.op);
    case 'nop':
      return;
    case 'x87':
      return x87(m, I);
    case 'cmpf':
    case 'ldmxcsr':
    case 'stmxcsr':
    case 'fxsave':
    case 'fxrstor':
      return fpstate(m, I);
    case 'jcc':
      if (cond(I.cc, rflags(m))) q[16] = I.target;
      return 'ok';
    case 'jrcxz':
      if ((I.a32 ? q[1] & 0xffffffffn : q[1]) === 0n) q[16] = I.target;
      return 'ok';
    case 'jmp':
      q[16] = I.target;
      return 'ok';
    case 'call':
      push(m, I.next);
      q[16] = I.target;
      return 'ok';
    case 'callr': {
      const t = iRead(m, I.d, 8);
      push(m, I.next);
      q[16] = t;
      return 'ok';
    }
    case 'jmpr':
      q[16] = iRead(m, I.d, 8);
      return 'ok';
    case 'iretq': {
      // X86-WINE-NEXT: in user mode at the same level: rip, cs, rflags, rsp, ss from the stack. Linux x86-64 user code has
      // cs 0x33 (64-bit) and ss 0x2b; another cs (32-bit code) is not run. Only the arithmetic flags are kept (as popf).
      const rip = pop(m),
        cs = pop(m),
        fl = pop(m),
        sp = pop(m);
      if (cs !== 0x33n)
        throw new Error(`iretq to cs 0x${cs.toString(16)} at 0x${I.rip.toString(16)}: only 64-bit code`);
      q[4] = sp;
      setExpl(m, Number(fl & 0x8d5n));
      q[Q_DF] = (fl >> 10n) & 1n;
      q[16] = rip;
      return 'ok';
    }
    case 'ret':
      q[16] = pop(m);
      if (I.pop) q[4] += BigInt(I.pop);
      return 'ok';
    case 'syscall':
      return doSyscall(m);
    case 'cmpxchg8b':
    case 'cmpxchg16b':
      return cmpxchgWide(m, I);
    case 'rdrand':
    case 'rdseed': {
      // a random value and CF=1 (the other arithmetic flags 0); cpuid does not offer them, as before
      const r = crypto.getRandomValues(new BigUint64Array(1))[0];
      iWrite(m, I.d, I.w, r);
      setExpl(m, 1);
      return;
    }
    case 'cpuid':
      cpuid(m);
      return;
    case 'rdtsc': {
      const t = BigInt(Math.floor(performance.now() * 1e6));
      q[0] = t & 0xffffffffn;
      q[2] = (t >> 32n) & 0xffffffffn;
      return;
    }
    case 'movs':
    case 'stos':
    case 'cmps':
    case 'scas':
    case 'lods':
      return stringOp(m, I);
    case 'hlt':
    case 'ud2':
      throw new Error(`${I.op} at 0x${I.rip.toString(16)}`);
    default:
      return sse(m, I);
  }
}

function shift(m, I) {
  const w = I.w,
    bits = w * 8,
    mk = MASK[w];
  let cnt = Number(iRead(m, I.s, 1) & (w === 8 ? 63n : 31n));
  if (I.op === 'rcl' || I.op === 'rcr') cnt %= bits + 1;
  if (!cnt) {
    if (w === 4 && I.d.k === 'r') m.q[I.d.r] &= 0xffffffffn;
    return;
  } // count 0: no flag change, but a 32-bit register is still written
  const a = iRead(m, I.d, w),
    f0 = rflags(m),
    B = BigInt(bits),
    c = BigInt(cnt);
  let r, cf, of;
  switch (I.op) {
    case 'shl':
      r = (a << c) & mk;
      cf = cnt <= bits ? (a >> (B - c)) & 1n : 0n;
      of = ((r >> (B - 1n)) & 1n) ^ cf;
      break;
    case 'shr':
      r = a >> c;
      cf = (a >> (c - 1n)) & 1n;
      of = (a >> (B - 1n)) & 1n;
      break;
    case 'sar':
      r = BigInt.asUintN(bits, sx(a, w) >> c);
      cf = (sx(a, w) >> (c - 1n)) & 1n;
      of = 0n;
      break;
    case 'rol': {
      const k = c % B;
      r = ((a << k) | (a >> (B - k))) & mk;
      cf = r & 1n;
      of = ((r >> (B - 1n)) & 1n) ^ cf;
      break;
    }
    case 'ror': {
      const k = c % B;
      r = ((a >> k) | (a << (B - k))) & mk;
      cf = (r >> (B - 1n)) & 1n;
      of = ((r >> (B - 1n)) ^ (r >> (B - 2n))) & 1n;
      break;
    }
    case 'rcl': {
      const x = (BigInt(f0 & 1) << B) | a,
        M = (1n << (B + 1n)) - 1n;
      const y = ((x << c) | (x >> (B + 1n - c))) & M;
      r = y & mk;
      cf = y >> B;
      of = ((r >> (B - 1n)) & 1n) ^ cf;
      break;
    }
    case 'rcr': {
      const x = (BigInt(f0 & 1) << B) | a,
        M = (1n << (B + 1n)) - 1n;
      const y = ((x >> c) | (x << (B + 1n - c))) & M;
      r = y & mk;
      cf = y >> B;
      of = ((r >> (B - 1n)) ^ (r >> (B - 2n))) & 1n;
      break;
    }
  }
  if (I.op[0] === 'r')
    setExpl(m, (f0 & ~0x801) | Number(cf) | (Number(of) << 11)); // rotates keep SF ZF PF AF
  else if (w >= 4)
    setFlags(m, I.op === 'shl' ? K_SHL : I.op === 'shr' ? K_SHR : K_SAR, w, a, c, r); // lazy, same as the JIT
  else setExpl(m, Number(cf) | szp(r, w) | (Number(of) << 11));
  iWrite(m, I.d, w, r);
}

// pushf/popf, and cld/std (X86-STD-DF): popf takes the five status flags and DF; pushf shows them with IF and bit 1
function flagOp(m, op) {
  const q = m.q;
  if (op === 'pushf') push(m, BigInt(rflags(m) | 0x202 | dfBit(m)));
  else if (op === 'popf') {
    const f = pop(m);
    setExpl(m, Number(f & 0x8d5n));
    q[Q_DF] = (f >> 10n) & 1n;
  } else q[Q_DF] = op === 'std' ? 1n : 0n;
}

// X86-STD-DF: the direction flag as rflags shows it (bit 10), for pushf, syscall's r11 and a signal's ucontext
export const dfBit = (m) => (m.q[Q_DF] ? 0x400 : 0);

function stringOp(m, I) {
  const q = m.q,
    w = I.w,
    down = q[Q_DF] !== 0n,
    W = down ? -BigInt(w) : BigInt(w), // X86-STD-DF: DF = 1 steps rsi/rdi down (the registers wrap as on x86)
    rep = I.rep;
  if (rep && q[1] === 0n) return;
  // short ones (under 16 elements) stay on the loop: the range checks would cost more than they save
  if (
    rep &&
    REP_BULK &&
    q[1] >= 16n &&
    (I.op === 'stos' || I.op === 'movs') &&
    (down ? repBulkDown(m, I.op, w) : repBulk(m, I.op, w, W))
  )
    return;
  for (;;) {
    switch (I.op) {
      case 'movs':
        mset(m, q[7], w, mget(m, q[6], w));
        q[6] += W;
        q[7] += W;
        break;
      case 'stos':
        mset(m, q[7], w, q[0]);
        q[7] += W;
        break;
      case 'lods':
        iWrite(m, { k: 'r', r: 0 }, w, mget(m, q[6], w));
        q[6] += W;
        break;
      case 'cmps': {
        const a = mget(m, q[6], w),
          b = mget(m, q[7], w);
        setFlags(m, K_SUB, w, a, b, (a - b) & MASK[w]);
        q[6] += W;
        q[7] += W;
        break;
      }
      case 'scas': {
        const a = q[0] & MASK[w],
          b = mget(m, q[7], w);
        setFlags(m, K_SUB, w, a, b, (a - b) & MASK[w]);
        q[7] += W;
        break;
      }
    }
    if (!rep) return;
    q[1]--;
    m.icount++;
    if (q[1] === 0n) return;
    if (I.op === 'cmps' || I.op === 'scas') {
      const zf = (rflags(m) >> 6) & 1;
      if (rep === 0xf3 ? !zf : zf) return;
    }
  }
}

// X86-WEBKIT-MEM: rep stos / rep movs (musl's memset and memcpy) done in one typed-array call instead of one BigInt
// step per element. The element loop above made ~5 BigInts per element: a 20 MB memset left ~300 MB of garbage that
// JavaScriptCore kept as the Worker's resident memory (container WebKit, x86jit/tests/worker-mem.mjs). Same results
// as the loop (rcx/rsi/rdi/icount as after the last element; X86-STD-DF: with DF = 1, repBulkDown: the range ends at rdi/rsi and goes
// down). Falls back to the loop (returns false) when a range leaves the window (the loop faults at the same element) or
// when movs overlaps in the direction it walks (forward: dst inside (src, src + n); down: src inside (dst, dst + n):
// the loop repeats a pattern there, copyWithin would not), and while the
// machine has shared maps (Wine mode, os/shm.mjs: their bytes live in the page's pool).
let REP_BULK = !globalThis.process?.env?.NOREPBULK;
/** tests (tests/rep-bulk.mjs): false = the element loop only, as before X86-WEBKIT-MEM */
export const setRepBulk = (v) => {
  REP_BULK = v;
};
function repBulk(m, op, w, W) {
  if (m.shm && m.shm.maps.length) return false; // shared maps (os/shm.mjs) go through mget/mset, element by element
  const q = m.q,
    n = q[1],
    bytes = n * W;
  if (bytes > 1n << 32n) return false;
  const nb = Number(bytes),
    d0 = q[7];
  let dl, sl;
  try {
    dl = lin(d0);
    if (lin(d0 + bytes - 1n) !== dl + nb - 1) return false;
    if (op === 'movs') {
      sl = lin(q[6]);
      if (lin(q[6] + bytes - 1n) !== sl + nb - 1) return false;
      if (dl > sl && dl < sl + nb) return false;
    }
  } catch {
    return false;
  }
  const u8 = m.u8;
  if (op === 'movs') {
    u8.copyWithin(dl, sl, sl + nb);
    q[6] += bytes;
  } else {
    let v = q[0] & MASK[w];
    for (let i = 0; i < w; i++, v >>= 8n) u8[dl + i] = Number(v & 0xffn);
    // pattern doubling: each copy is from earlier, already written bytes and never overlaps its source
    for (let have = w; have < nb; have *= 2) u8.copyWithin(dl + have, dl, dl + Math.min(have, nb - have));
  }
  q[7] += bytes;
  q[1] = 0n;
  m.icount += Number(n);
  return true;
}

// rep stos's bytes with DF = 1: as repBulk's (one element, then pattern doubling)
function bulkFill(u8, dl, nb, rax, w) {
  let v = rax & MASK[w];
  for (let i = 0; i < w; i++, v >>= 8n) u8[dl + i] = Number(v & 0xffn);
  for (let have = w; have < nb; have *= 2) u8.copyWithin(dl + have, dl, dl + Math.min(have, nb - have));
}

// X86-STD-DF: repBulk with DF = 1 (kept apart so that the DF = 0 path above does the same work as before): the range
// ends at rdi (rsi), its lowest element n - 1 elements below; movs falls back when src is inside (dst, dst + n)
function repBulkDown(m, op, w) {
  if (m.shm && m.shm.maps.length) return false;
  const q = m.q,
    n = q[1],
    W = BigInt(w),
    bytes = n * W;
  if (bytes > 1n << 32n) return false;
  const nb = Number(bytes),
    d0 = q[7] - bytes + W,
    s0 = q[6] - bytes + W;
  let dl, sl;
  try {
    dl = lin(d0);
    if (lin(d0 + bytes - 1n) !== dl + nb - 1) return false;
    if (op === 'movs') {
      sl = lin(s0);
      if (lin(s0 + bytes - 1n) !== sl + nb - 1) return false;
      if (sl > dl && sl < dl + nb) return false;
    }
  } catch {
    return false;
  }
  if (op === 'movs') {
    m.u8.copyWithin(dl, sl, sl + nb);
    q[6] -= bytes; // the registers wrap as on x86 (BigUint64Array)
  } else bulkFill(m.u8, dl, nb, q[0], w);
  q[7] -= bytes;
  q[1] = 0n;
  m.icount += Number(n);
  return true;
}

// CPUID: a plain x86-64 CPU up to SSE2 (spec 1, rule 4).
function cpuid(m) {
  const q = m.q,
    leaf = Number(q[0] & 0xffffffffn);
  const str = (s) =>
    [0, 4, 8].map(
      (i) =>
        BigInt(
          s.charCodeAt(i) | (s.charCodeAt(i + 1) << 8) | (s.charCodeAt(i + 2) << 16) | (s.charCodeAt(i + 3) << 24),
        ) & 0xffffffffn,
    );
  let a = 0n,
    b = 0n,
    c = 0n,
    d = 0n;
  if (leaf === 0) {
    a = 1n;
    [b, d, c] = str('GenuineIntel');
  } else if (leaf === 1) {
    a = 0x000006f6n;
    b = 0x00010800n;
    // SSE2 only by default: with v2, glibc picks its SSE4.2 string functions; the JIT compiles their pcmpistri
    // (X86-V2-JIT), but strcmp/strncmp of long strings stay 5-27% slower than the SSE2 ones [Node], so the default
    // stays (docs/briefs/X86-SWEEP.md, "v2 JIT"). X86_CPUID=v2 (Node only, for tests) offers what x86jit has of
    // x86-64-v2: SSE3, SSSE3, CX16, SSE4.1, SSE4.2, POPCNT (LAHF is in 0x80000001). Never AVX, MOVBE, AES, PCLMUL.
    c = globalThis.process?.env?.X86_CPUID === 'v2' ? 0x00982201n : 0n;
    d = 0x078bfbffn & ~(1n << 28n);
  } else if (leaf === 0x80000000) a = 0x80000001n;
  else if (leaf === 0x80000001) {
    c = 1n;
    d = (1n << 11n) | (1n << 20n) | (1n << 29n);
  }
  q[0] = a;
  q[3] = b;
  q[1] = c;
  q[2] = d;
}

// cmpxchg8b m64 (edx:eax vs memory, ecx:ebx stored) and cmpxchg16b m128 (rdx:rax, rcx:rbx); only ZF changes.
// The guest runs one thread at a time, so the compare and store need no lock. (No #GP for a misaligned m128.)
function cmpxchgWide(m, I) {
  const q = m.q,
    a = iAddr(m, I.d),
    n = I.op === 'cmpxchg16b' ? 8 : 4,
    lo = mget(m, a, n),
    hi = mget(m, a + BigInt(n), n),
    M = n === 8 ? M64 : 0xffffffffn,
    eq = lo === (q[0] & M) && hi === (q[2] & M),
    f = rflags(m) & 0x895;
  if (eq) {
    mset(m, a, n, q[3]);
    mset(m, a + BigInt(n), n, q[1]);
  } else {
    q[0] = lo; // a 32-bit form writes eax/edx, so the upper halves become 0
    q[2] = hi;
  }
  setExpl(m, f | (eq ? 0x40 : 0));
}
