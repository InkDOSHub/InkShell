// X86-WEBKIT-MEM: the interpreter's bulk rep stos / rep movs (cpu/interp.mjs repBulk) against the element loop it
// replaces, on random cases: every width, rep and repne, counts 0..5000 and huge, overlapping and disjoint movs both
// ways, ranges that end at or cross the window's end (fault); X86-STD-DF: DF = 0 and 1. Compares registers, rip,
// icount, the error and the bytes.
// usage: node x86jit/tests/rep-bulk.mjs [cases]   Ends with === SUMMARY ===.
import { makeMachine, interpBlock, setRepBulk, BASE } from '../core.mjs';

const WIN = 65536,
  WIN_SIZE = 256 << 20; // cpu/consts.mjs

const N = +(process.argv[2] || 3000);
let seed = 12345;
const rnd = (n) => {
  seed = (seed * 1103515245 + 12345) >>> 0;
  return Math.floor((seed / 2 ** 32) * n);
};
const OPS = [
  ['stosb', [0xaa], 1],
  ['stosw', [0x66, 0xab], 2],
  ['stosd', [0xab], 4],
  ['stosq', [0x48, 0xab], 8],
  ['movsb', [0xa4], 1],
  ['movsw', [0x66, 0xa5], 2],
  ['movsd', [0xa5], 4],
  ['movsq', [0x48, 0xa5], 8],
];
const CODE = BASE + 0x1000n,
  D1 = BASE + 0x200000n, // a data area well inside the window
  END = BASE + BigInt(WIN_SIZE); // first address past the window
const ms = [makeMachine(), makeMachine()];
// code: op k with prefix p at CODE + (k * 2 + p) * 16, then jmp $ (ends the block)
for (const m of ms)
  OPS.forEach(([, enc], k) =>
    [0xf3, 0xf2].forEach((pre, p) => {
      const at = Number(CODE - BASE) + WIN + (k * 2 + p) * 16;
      m.u8.set([pre, ...enc, 0xeb, 0xfe], at);
    }),
  );
const AREA = 1 << 17; // bytes compared around each range
let fails = 0;
const t = [0, 0];
// huge counts only near the window's end (the loop then faults after a few thousand elements)
const counts = (nearEnd) => {
  const r = rnd(nearEnd ? 10 : 9);
  if (r === 0) return BigInt(rnd(3));
  if (r < 6) return BigInt(rnd(64));
  if (r < 9) return BigInt(rnd(5000));
  return [1n << 40n, (1n << 64n) - 1n, 1n << 61n][rnd(3)];
};
for (let c = 0; c < N; c++) {
  const k = rnd(OPS.length),
    p = rnd(2),
    [name] = OPS[k];
  // where: inside, or near the window's end (the range may cross it)
  const nearEnd = rnd(4) === 0,
    n = counts(nearEnd);
  // X86-STD-DF: DF = 1 (down) in half the cases; down, "near the end" is near the window's start
  const down = rnd(2) === 1,
    edge = down ? BASE + BigInt(rnd(4096)) : END - BigInt(rnd(4096) + 1);
  const base = nearEnd ? edge : D1 + BigInt(rnd(4096));
  const src = base + BigInt(rnd(2) ? rnd(64) - 32 : rnd(20000) - 10000),
    dst = base;
  const fill = rnd(256);
  const lo = Math.max(WIN, Number(dst - BASE) + WIN - AREA / 2),
    hi = Math.min(WIN + WIN_SIZE, lo + AREA + 4096);
  const res = [];
  for (const [i, m] of ms.entries()) {
    setRepBulk(i === 0);
    for (let j = lo; j < hi; j++) m.u8[j] = (j * 31 + fill) & 255;
    const slo = Math.max(WIN, Number(src - BASE) + WIN - 16384),
      shi = Math.min(WIN + WIN_SIZE, slo + 32768);
    for (let j = slo; j < shi; j++) m.u8[j] = (j * 31 + fill) & 255;
    m.q.fill(0n, 0, 17);
    m.q[26] = down ? 1n : 0n; // cpu/fpstate.mjs Q_DF
    m.q[0] = 0x0102030405060708n ^ BigInt(fill);
    m.q[1] = n;
    m.q[6] = src;
    m.q[7] = dst;
    m.q[16] = CODE + BigInt((k * 2 + p) * 16);
    m.icount = 0;
    let err = '';
    const t0 = performance.now();
    try {
      interpBlock(m);
    } catch (e) {
      err = e.message;
    }
    t[i] += performance.now() - t0;
    res.push({
      q: [...m.q.slice(0, 17), m.q[26]].join(','),
      ic: m.icount,
      err,
      mem: m.u8.slice(lo, hi),
      smem: m.u8.slice(slo, shi),
    });
  }
  const [a, b] = res;
  const same =
    a.q === b.q &&
    a.ic === b.ic &&
    a.err === b.err &&
    Buffer.compare(a.mem, b.mem) === 0 &&
    Buffer.compare(a.smem, b.smem) === 0;
  if (!same) {
    fails++;
    if (fails < 10)
      console.log(
        `DIFF case ${c}: ${p ? 'repne' : 'rep'} ${name}${down ? ' (DF=1)' : ''} n=${n} dst=${dst.toString(16)} src=${src.toString(16)} ` +
          `q ${a.q === b.q} icount ${a.ic}/${b.ic} err '${a.err}'/'${b.err}' mem ${Buffer.compare(a.mem, b.mem) === 0}`,
      );
  }
}
setRepBulk(true);
console.log('=== SUMMARY ===');
console.log(
  `${fails ? 'FAIL' : 'OK'} rep-bulk: ${N - fails}/${N} cases equal; time bulk ${t[0].toFixed(0)} ms, loop ${t[1].toFixed(0)} ms`,
);
process.exit(fails ? 1 : 0);
