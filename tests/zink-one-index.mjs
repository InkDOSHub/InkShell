// VK-FIXES (+ GL-ZINK-PRESENT defaultIndexDrop): unit checks of the fixes in the Vulkan renderer (vendor/unkernel/_chunks/core.mjs, patched by
// tools/patch-unkernel-vk.mjs). Each check reads the function from the patched file, so it fails on main's copy:
// 1. oneElementIndex: a computed index into a one-element descriptor array (ubo[1], sampler[1]) becomes the constant 0;
// 2. vkCreateDescriptorSetLayout: a one-element binding gets an opts.arrays entry;
// 3. vkUpdateDescriptorSets: a null buffer or image view (VK_EXT_robustness2 nullDescriptor, sent as id 0) drops the
//    descriptor, so binding takes the renderer's zeroed placeholder.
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
  'the shader module goes through it (and through defaultIndexDrop)',
  /code = defaultIndexDrop\(oneElementIndex\(spirv1dTo2d\(code\.slice\(\)\)\)\);/.test(src),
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
