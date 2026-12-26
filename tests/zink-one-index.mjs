// GL-ZINK: the renderer's SPIR-V pre-passes: Index 0 decorations dropped without dual-source blending, and one
// that gives a computed index into a one-element descriptor array the constant 0
// (Zink's ubo[1]/sampler[1]); run: node tests/zink-one-index.mjs [vendor/unkernel/_chunks/core.mjs]
import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2] || 'vendor/unkernel/_chunks/core.mjs', 'utf8');
const m = /function oneElementIndex\(code\) \{[\s\S]*?\n\}\n/.exec(src)[0];
const oneElementIndex = new Function(m + 'return oneElementIndex;')();
const m2 = /function defaultIndexDrop\(code\) \{[\s\S]*?\n\}\n/.exec(src)[0];
const defaultIndexDrop = new Function(m2 + 'return defaultIndexDrop;')();
const mod = (zero) =>
  new Uint8Array(
    new Uint32Array([
      0x07230203,
      0x10000,
      0,
      20,
      0,
      (4 << 16) | 21,
      1,
      32,
      0,
      (4 << 16) | 43,
      1,
      2,
      1,
      ...(zero ? [(4 << 16) | 43, 1, 11, 0] : []),
      (3 << 16) | 22,
      3,
      32,
      (4 << 16) | 28,
      4,
      3,
      2,
      (4 << 16) | 32,
      5,
      2,
      4,
      (4 << 16) | 32,
      6,
      2,
      3,
      (4 << 16) | 59,
      5,
      7,
      2,
      (5 << 16) | 65,
      6,
      9,
      7,
      8,
      (5 << 16) | 65,
      6,
      10,
      7,
      2,
    ]).buffer,
  );
let ok = 0,
  fail = 0;
const t = (n, c) => {
  console.log((c ? 'OK   ' : 'FAIL ') + n);
  c ? ok++ : fail++;
};
const a = new Uint32Array(oneElementIndex(mod(false)).buffer);
t(
  'adds constant 0 with a new id and bumps the bound',
  a[3] === 21 && a[9] === ((4 << 16) | 43) && a[10] === 1 && a[11] === 20 && a[12] === 0,
);
t('the computed index becomes the new 0', a[a.length - 6] === 20);
t('a constant index is kept', a[a.length - 1] === 2);
const b = new Uint32Array(oneElementIndex(mod(true)).buffer);
t('reuses an existing int 0 (same length)', b.length === mod(true).length / 4 && b[3] === 20 && b[b.length - 6] === 11);
const two = new Uint32Array(mod(false).buffer.slice(0));
two[12] = 2;
t('a two-element array is left alone', oneElementIndex(new Uint8Array(two.buffer)).buffer === two.buffer);
const fnVar = new Uint32Array(mod(false).buffer.slice(0));
fnVar[fnVar.indexOf((4 << 16) | 59) + 3] = 7; // a Function-storage array of one is not a descriptor
const fnOut = oneElementIndex(new Uint8Array(fnVar.buffer));
t(
  'a non-descriptor variable is left byte for byte',
  fnOut.buffer === fnVar.buffer && Buffer.compare(Buffer.from(fnOut), Buffer.from(fnVar.buffer)) === 0,
);
// Index decorations: OpDecorate %v Location L (30) / Index I (32), then the output variables
const deco = (list) =>
  new Uint32Array([
    0x07230203,
    0x10000,
    0,
    20,
    0,
    ...list.flatMap(([v, d, x]) => [(4 << 16) | 71, v, d, x]),
    (4 << 16) | 59,
    5,
    7,
    3,
    (4 << 16) | 59,
    5,
    8,
    3,
  ]);
const zink = deco([
  [7, 30, 0],
  [7, 32, 0],
  [8, 30, 1],
  [8, 32, 0],
]);
const zOut = new Uint32Array(defaultIndexDrop(new Uint8Array(zink.buffer)).buffer);
t(
  'Index 0 without dual-source blending is dropped (Zink, locations 0 and 1)',
  zOut.length === zink.length - 8 && !zOut.some((x, i) => x === 32 && zOut[i - 2] === ((4 << 16) | 71)),
);
const dual = deco([
  [7, 30, 0],
  [7, 32, 0],
  [8, 30, 0],
  [8, 32, 1],
]);
t(
  'a real dual-source pair (location 0, index 0 and 1) is left byte for byte',
  defaultIndexDrop(new Uint8Array(dual.buffer)).buffer === dual.buffer,
);
console.log('=== SUMMARY ===');
console.log(`RESULT ${fail ? 'FAIL' : 'OK'} ${ok} ok, ${fail} fail`);
