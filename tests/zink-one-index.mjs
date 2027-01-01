// VK-FIXES (+ GL-ZINK-PRESENT defaultIndexDrop): unit checks of the fixes in the Vulkan renderer (vendor/unkernel/_chunks/core.mjs, patched by
// tools/patch-unkernel-vk.mjs). Each check reads the function from the patched file, so it fails on main's copy:
// 1. oneElementIndex: a computed index into a one-element descriptor array (ubo[1], sampler[1]) becomes the constant 0;
// 2. vkCreateDescriptorSetLayout: a one-element binding gets an opts.arrays entry;
// 3. vkUpdateDescriptorSets: a null buffer or image view (VK_EXT_robustness2 nullDescriptor, sent as id 0) drops the
//    descriptor, so binding takes the renderer's zeroed placeholder.
// 4. GL-ZINK-WEBKIT uboVec4: a stride-4 word array in a uniform block becomes vec4 words with stride 16 (Safari's WebGPU has
//    no uniform_buffer_standard_layout); also run through the shader translator on a real Zink vertex shader
//    (tests/fixtures/zink-ubo-vert.spv, Mesa Zink's output for peglgears).
// run: node tests/zink-one-index.mjs [vendor/unkernel/_chunks/core.mjs]
import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2] || 'vendor/unkernel/_chunks/core.mjs', 'utf8');
let ok = 0,
  fail = 0;
const t = (n, c) => {
  console.log((c ? 'OK   ' : 'FAIL ') + n);
  c ? ok++ : fail++;
};
const grab = (re, name) => {
  const m = re.exec(src);
  if (!m) t(`${name} found in the renderer`, false);
  return m?.[0];
};
const DT = { SAMPLER: 0, COMBINED: 1, SAMPLED_IMAGE: 2, STORAGE_IMAGE: 3, UNIFORM: 6, STORAGE: 7 };
const dkey = (binding, element) => binding + element * 2 ** 21;

// 1. oneElementIndex
const oneSrc = grab(/function oneElementIndex\(code\) \{[\s\S]*?\n\}\n/, 'oneElementIndex');
const oneElementIndex = oneSrc ? new Function(oneSrc + 'return oneElementIndex;')() : (c) => c;
// %1 int32, %2 = 1, [%11 = 0], %3 float, %4 = float[%2], %5 = Uniform ptr %4, %6 = Uniform ptr %3,
// %7 = Uniform var %5, %9 = chain %7[%8] (computed), %10 = chain %7[%2] (constant)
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
t(
  'the shader module goes through it (and through defaultIndexDrop and uboVec4)',
  // KWVK-D3D9-B wraps the chain in cullToClip
  /code = cullToClip\(uboVec4\(defaultIndexDrop\(oneElementIndex\(spirv1dTo2d\(code\.slice\(\)\)\)\)\)\);/.test(src),
);

// 1b. GL-ZINK-PRESENT defaultIndexDrop: OpDecorate (op 71, 4 words) %id Location(30) n / Index(32) n
const dropSrc = grab(/function defaultIndexDrop\(code\) \{[\s\S]*?\n\}\n/, 'defaultIndexDrop');
const defaultIndexDrop = dropSrc ? new Function(dropSrc + 'return defaultIndexDrop;')() : (c) => c;
const deco = (id, kind, n) => [(4 << 16) | 71, id, kind, n];
const spv = (...d) => new Uint8Array(new Uint32Array([0x07230203, 0x10000, 0, 20, 0, ...d.flat()]).buffer);
const words = (u8) => Array.from(new Uint32Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.length)));
const z1 = defaultIndexDrop(spv(deco(1, 30, 0), deco(1, 32, 0), deco(2, 30, 1), deco(2, 32, 0)));
t(
  'Index 0 is dropped at Locations 0 and 1 (no dual-source blending)',
  JSON.stringify(words(z1)) === JSON.stringify(words(spv(deco(1, 30, 0), deco(2, 30, 1)))),
);
const dual = spv(deco(1, 30, 0), deco(1, 32, 0), deco(2, 30, 0), deco(2, 32, 1));
t(
  'dual-source blending (an Index 1) keeps Location 0 Index 0',
  JSON.stringify(words(defaultIndexDrop(dual))) === JSON.stringify(words(dual)),
);
const none = spv(deco(1, 30, 0));
t('a module with no Index is left as it is', defaultIndexDrop(none) === none);

// 4. uboVec4. %1 u32, %2 i32, %3 = N, %4 = u32[N] stride 4, %5 = Block { %4 at 0 }, %6 = ptr<SC, %5>, %7 = var %6,
// %8 = Uniform ptr u32, %9 = 0, %10 = 5, %15 = an i32 undef (a computed index), %16 = %7[0][5], %17 = %7[0][%15]
const uboSrc = ['uboScan', 'uboTargets', 'uboChains', 'uboVec4']
  .map((n) => grab(new RegExp(`function ${n}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`), n) || '')
  .join('');
const uboVec4 = /function uboVec4/.test(uboSrc) ? new Function(uboSrc + 'return uboVec4;')() : (c) => c;
const uboMod = ({ n = 8, sc = 2, extra = [] } = {}) =>
  spv(
    deco(4, 6, 4),
    [(3 << 16) | 71, 5, 2],
    [(5 << 16) | 72, 5, 0, 35, 0],
    [(4 << 16) | 21, 1, 32, 0],
    [(4 << 16) | 21, 2, 32, 1],
    [(4 << 16) | 43, 1, 3, n],
    [(4 << 16) | 28, 4, 1, 3],
    [(3 << 16) | 30, 5, 4],
    [(4 << 16) | 32, 6, sc, 5],
    [(4 << 16) | 59, 6, 7, sc],
    [(4 << 16) | 32, 8, sc, 1],
    [(4 << 16) | 43, 1, 9, 0],
    [(4 << 16) | 43, 1, 10, 5],
    [(2 << 16) | 19, 11],
    [(3 << 16) | 33, 12, 11],
    [(5 << 16) | 54, 11, 13, 0, 12],
    [(2 << 16) | 248, 14],
    [(3 << 16) | 1, 2, 15],
    [(6 << 16) | 65, 8, 16, 7, 9, 10],
    [(6 << 16) | 65, 8, 17, 7, 9, 15],
    extra,
    [(1 << 16) | 253],
    [(1 << 16) | 56],
  );
const find = (ws, op, pred = () => true) => {
  for (let i = 5; i < ws.length; i += ws[i] >>> 16 || 1)
    if ((ws[i] & 65535) === op && pred(ws, i)) return ws.slice(i, i + (ws[i] >>> 16));
  return null;
};
const u1 = words(uboVec4(uboMod()));
const arr = find(u1, 28, (ws, i) => ws[i + 1] === 4);
const v4 = arr && find(u1, 23, (ws, i) => ws[i + 1] === arr[2]);
const cv = (id) => find(u1, 43, (ws, i) => ws[i + 2] === id)?.[3];
t(
  'the word array becomes vec4 words, a quarter as long, stride 16',
  v4?.[2] === 1 &&
    v4?.[3] === 4 &&
    cv(arr[3]) === 2 &&
    find(u1, 71, (ws, i) => ws[i + 1] === 4 && ws[i + 2] === 6)?.[3] === 16,
);
const c16 = find(u1, 65, (ws, i) => ws[i + 2] === 16);
t('a constant index 5 becomes [1][1]', c16?.length === 7 && cv(c16[5]) === 1 && cv(c16[6]) === 1);
const c17 = find(u1, 65, (ws, i) => ws[i + 2] === 17);
const bc = find(u1, 124, (ws, i) => ws[i + 3] === 15);
const shr = bc && find(u1, 194, (ws, i) => ws[i + 3] === bc[2]);
const and = bc && find(u1, 199, (ws, i) => ws[i + 3] === bc[2]);
t(
  'a computed (signed) index i becomes [u32(i) >> 2][u32(i) & 3]',
  bc?.[1] === 1 && cv(shr?.[4]) === 2 && cv(and?.[4]) === 3 && c17?.[5] === shr[2] && c17?.[6] === and[2],
);
t('the id bound covers the new ids', u1[3] > Math.max(...[arr[2], c17?.[5], c17?.[6]]));
const u6 = words(uboVec4(uboMod({ n: 6 })));
t(
  'a length that is not a multiple of 4 rounds up (6 words: 2 vec4)',
  (() => {
    const a6 = find(u6, 28, (ws, i) => ws[i + 1] === 4);
    return find(u6, 43, (ws, i) => ws[i + 2] === a6?.[3])?.[3] === 2;
  })(),
);
const pc = uboMod({ sc: 9 });
t('a push-constant block is left byte for byte', uboVec4(pc) === pc);
const whole = uboMod({ extra: [(4 << 16) | 61, 5, 18, 7] });
t('a block loaded whole (not through access chains) is left as it is', uboVec4(whole) === whole);
const { loadVkShader } = await import(
  new URL(`../${process.argv[2] || 'vendor/unkernel/_chunks/core.mjs'}`, import.meta.url)
);
const naga = await loadVkShader(
  new Uint8Array(fs.readFileSync(new URL('../vendor/unkernel/kwvk-naga.wasm', import.meta.url))),
);
const zv = new Uint8Array(fs.readFileSync(new URL('fixtures/zink-ubo-vert.spv', import.meta.url)));
const zopts = { stage: 'vertex', entryPoint: 'main', arrays: { '0.0': { base: 0, count: 1 } } };
const zb = naga.translate(zv, zopts),
  za = naga.translate(uboVec4(zv), zopts);
const idx = (s) =>
  [...s.matchAll(/member\[(\d+)u\](?:\[(\d+)u\])?/g)].map((m) => (m[2] === undefined ? +m[1] : m[1] * 4 + +m[2]));
t(
  'a real Zink shader no longer needs uniform_buffer_standard_layout',
  zb.requires?.includes('uniform_buffer_standard_layout') &&
    !za.requires?.length &&
    /array<vec4<u32>, 10>/.test(za.wgsl),
);
t(
  'it reads the same words (each constant [i] is [i >> 2][i & 3])',
  JSON.stringify([...new Set(idx(zb.wgsl))].sort((a, b) => a - b)) ===
    JSON.stringify([...new Set(idx(za.wgsl))].sort((a, b) => a - b)) && idx(za.wgsl).length > 30,
);

// 2. and 3.: the two handlers, run on a stub context
const method = (name) => grab(new RegExp(`\\n\\t${name}\\(c, msg\\) \\{[\\s\\S]*?\\n\\t\\},\\n`), name);
const lay = method('vkCreateDescriptorSetLayout');
const upd = method('vkUpdateDescriptorSets');
const h = lay && upd ? new Function('DT', 'dkey', `return {${lay}${upd}};`)(DT, dkey) : {};
const objs = new Map();
const c = {
  put: (id, o) => objs.set(id, o),
  get: (id) => objs.get(id),
  log: () => {},
};
if (h.vkCreateDescriptorSetLayout) {
  h.vkCreateDescriptorSetLayout(c, {
    id: 1,
    bindings: [
      { binding: 0, descriptorType: DT.UNIFORM, descriptorCount: 1 },
      { binding: 1, descriptorType: DT.COMBINED, descriptorCount: 1 },
      { binding: 2, descriptorType: DT.STORAGE, descriptorCount: 3 },
    ],
  });
  const arr = objs.get(1).arrays;
  t(
    'one-element bindings get an arrays entry; bases stay apart',
    arr[0]?.count === 1 &&
      arr[1]?.count === 1 &&
      arr[2]?.count === 3 &&
      arr[0].base === 6 &&
      arr[1].base === 8 &&
      arr[2].base === 10,
  );
}
if (h.vkUpdateDescriptorSets) {
  const layout = objs.get(1);
  const set = { layout, desc: new Map(), cache: new Map() };
  objs.set(9, set);
  const write = (list) => h.vkUpdateDescriptorSets(c, { descriptorWrites: list });
  write([
    { dstSet: 9, dstBinding: 0, descriptorType: DT.UNIFORM, bufferInfo: [{ buffer: 5, offset: 0, range: 16 }] },
    { dstSet: 9, dstBinding: 1, descriptorType: DT.COMBINED, imageInfo: [{ sampler: 3, imageView: 4 }] },
    { dstSet: 9, dstBinding: 2, descriptorType: DT.STORAGE, bufferInfo: [{ buffer: 6 }, { buffer: 7 }, { buffer: 8 }] },
  ]);
  t('non-null writes are kept', set.desc.get(dkey(0, 0))?.buffer === 5 && set.desc.get(dkey(1, 0))?.imageView === 4);
  write([
    { dstSet: 9, dstBinding: 0, descriptorType: DT.UNIFORM, bufferInfo: [{ buffer: 0, offset: 0, range: 16 }] },
    { dstSet: 9, dstBinding: 1, descriptorType: DT.COMBINED, imageInfo: [{ sampler: 3, imageView: 0 }] },
    { dstSet: 9, dstBinding: 2, dstArrayElement: 1, descriptorType: DT.STORAGE, bufferInfo: [{ buffer: 0 }] },
  ]);
  t('a null buffer drops the descriptor (placeholder bound)', !set.desc.has(dkey(0, 0)));
  t('a null image view drops the descriptor', !set.desc.has(dkey(1, 0)));
  t(
    'a null array element drops only that element',
    set.desc.get(dkey(2, 0))?.buffer === 6 && !set.desc.has(dkey(2, 1)) && set.desc.get(dkey(2, 2))?.buffer === 8,
  );
  const sl = {
    layout: { bindings: new Map([[0, { type: DT.SAMPLER, count: 1 }]]), order: [0] },
    desc: new Map(),
    cache: new Map(),
  };
  objs.set(10, sl);
  write([{ dstSet: 10, dstBinding: 0, descriptorType: DT.SAMPLER, imageInfo: [{ sampler: 3, imageView: 0 }] }]);
  t('a sampler-only write (no view) is kept', sl.desc.get(dkey(0, 0))?.sampler === 3);
}
console.log('=== SUMMARY ===');
console.log(`RESULT ${fail ? 'FAIL' : 'OK'} ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
