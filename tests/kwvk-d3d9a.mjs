// KWVK-D3D9-A (path D rows 1-3, docs/briefs/DX9.md): unit checks, no browser.
// 1. The guest ICD source reports robustBufferAccess, occlusionQueryPrecise and multiViewport, with maxViewports 16
//    (the spec's least with multiViewport), and logs once when an app gives more than viewport/scissor 0.
// 2. The renderer's getQueryPoolResults (vendor/unkernel/_chunks/core.mjs, patched by tools/patch-unkernel-vk.mjs) gives
//    the occlusion count, not 0/1: run on a mock device whose resolved query values are 0, 7 and 1234.
// 3. The committed libvulkan_kw.so.gz holds the new log line (it was rebuilt from src/).
// run: node tests/kwvk-d3d9a.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
let ok = 0,
  fail = 0;
const t = (n, c) => {
  console.log((c ? 'OK   ' : 'FAIL ') + n);
  c ? ok++ : fail++;
};

// 1. ICD source
const icd = fs.readFileSync('vendor/kwvk-icd/src/icd.c', 'utf8');
t('robustBufferAccess reported', /\bf->robustBufferAccess = 1;/.test(icd));
t('occlusionQueryPrecise reported', /\bf->occlusionQueryPrecise = 1;/.test(icd));
t('multiViewport reported', /\bf->multiViewport = 1;/.test(icd));
t('maxViewports is 16', /\bl->maxViewports = 16;/.test(icd));
for (const call of ['vkCreateGraphicsPipelines', 'vkCmdSetViewport', 'vkCmdSetViewportWithCount', 'vkCmdSetScissor'])
  t(`${call} logs more than one viewport/scissor once`, icd.includes(`kw_multi_viewport("${call}"`));

// 2. renderer: occlusion counts
const core = fs.readFileSync('vendor/unkernel/_chunks/core.mjs', 'utf8');
const m = /\tgetQueryPoolResults\(c, msg\) \{[\s\S]*?\n\t\},\n/.exec(core);
t('getQueryPoolResults found in the renderer', !!m);
if (m) {
  const h = new Function('resolveQueries', 'BU', 'MAP_READ', `return {${m[0]}};`)(
    () => {},
    { MAP_READ: 1, COPY_DST: 8 },
    1,
  );
  const vals = [0n, 7n, 1234n];
  const stage = {
    mapAsync: async () => {},
    getMappedRange: () => new BigUint64Array(vals).buffer,
    unmap() {},
    destroy() {},
  };
  const p = { type: 0, set: {}, count: 3, avail: new Uint8Array([1, 1, 1]), written: new Uint8Array([1, 1, 1]) };
  const c = {
    get: () => p,
    dev: {
      createBuffer: () => stage,
      createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish() {} }),
      queue: { submit() {} },
    },
    checked: Promise.resolve(),
    stats: { bytesRead: 0 },
    log() {},
  };
  const r = await h.getQueryPoolResults(c, { queryPool: 1, firstQuery: 0, queryCount: 3 }).defer;
  const got = [...new BigUint64Array(r.bin.buffer, r.bin.byteOffset, 3)];
  t(`occlusion results are counts (got ${got.join(',')}, want 0,7,1234)`, got.join(',') === '0,7,1234');
}

// 3. the built ICD
const so = zlib.gunzipSync(fs.readFileSync('vendor/kwvk-icd/libvulkan_kw.so.gz'));
t('libvulkan_kw.so.gz rebuilt with the one-time viewport log', so.includes('only the first is used (logged once)'));

console.log('=== SUMMARY ===');
console.log(`${ok} OK, ${fail} FAIL`);
console.log(fail ? 'RESULT FAIL' : 'RESULT OK');
process.exit(fail ? 1 : 0);
