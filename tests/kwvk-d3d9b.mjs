// KWVK-D3D9-B (path D rows 4-6, docs/briefs/DX9.md): unit checks, no browser.
// 1. The guest ICD source reports fillModeNonSolid, shaderCullDistance (where clip-distances exists, maxCullDistances 8)
//    and shaderStorageImageWriteWithoutFormat; the committed libvulkan_kw.so.gz was rebuilt from that source (its
//    feature table holds the new bits: checked through the patch file's presence in build.sh).
// 2. Row 4: the renderer (vendor/unkernel/_chunks/core.mjs, patched by tools/patch-unkernel-vk.mjs) keeps a pipeline's
//    polygon mode, draws LINE as line-list / POINT as point-list, and its CPU wireframe indices (wireIndices) give the 3
//    edges of each triangle in list, strip and fan order (run on a mock device).
// 3. Row 5: cullToClip turns a vertex shader's cull distance into a clip distance; the result passes spirv-val and the
//    page's translator (kwvk-naga.wasm) gives WGSL with @builtin(clip_distances); a shader with both is left unchanged.
// 4. Row 6: an Unknown-format write-only storage image is typed by the bound view's format (format.<set>.<binding>).
// needs glslangValidator and spirv-val (apt: glslang-tools spirv-tools).   run: node tests/kwvk-d3d9b.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
let ok = 0,
  fail = 0;
const t = (n, c) => {
  console.log((c ? 'OK   ' : 'FAIL ') + n);
  c ? ok++ : fail++;
};

// 1. ICD source and build
const icd = fs.readFileSync('vendor/kwvk-icd/src/icd.c', 'utf8');
t('fillModeNonSolid reported', /\bf->fillModeNonSolid = 1;/.test(icd));
t('shaderCullDistance reported with clip distances', /\bf->shaderCullDistance = f->shaderClipDistance;/.test(icd));
t('maxCullDistances 8 with the feature', /if \(f->shaderCullDistance\)[^\n]*\n\t\tl->maxCullDistances = 8;/.test(icd));
t('shaderStorageImageWriteWithoutFormat reported', /\bf->shaderStorageImageWriteWithoutFormat = 1;/.test(icd));
t('build.sh names vk-d3d9b.patch', fs.readFileSync('vendor/kwvk-icd/build.sh', 'utf8').includes('vk-d3d9b.patch'));

// 2. polygon modes
const core = fs.readFileSync('vendor/unkernel/_chunks/core.mjs', 'utf8');
t('pipelines keep polygonMode', core.includes('polygonMode: [1, 2].includes(msg.rasterizationState?.polygonMode)'));
t(
  'LINE -> line-list, POINT -> point-list',
  core.includes('p.polygonMode === 1 ? "line-list" : "point-list" : TOPOLOGY[topoN]'),
);
t('the "drawn filled" log is gone', !core.includes('polygon modes other than FILL are unsupported'));
t(
  'indexed LINE draws get a compute-built list',
  core.includes('this.prepareWires(wires)') && core.includes('function wirePipeline(c)'),
);
const m = /\twireIndices\(kind, n\) \{[\s\S]*?\n\t\}\n/.exec(core);
t('wireIndices found', !!m);
if (m) {
  const h = new Function('BU', `return {${m[0]}};`)({ INDEX: 16 });
  const mk = () => ({
    c: { r: {} },
    scratch: [],
    dev: {
      createBuffer: ({ size }) => {
        const b = new ArrayBuffer(size);
        return { size, getMappedRange: () => b, unmap() {}, b };
      },
    },
  });
  const edges = (kind, n) => {
    const o = mk();
    const r = h.wireIndices.call(o, kind, n);
    return [...new Uint32Array(r.ib.buf.b, 0, r.count)].join(',');
  };
  t('list of 6 vertices: 2 triangles, 6 lines', edges(0, 6) === '0,1,1,2,2,0,3,4,4,5,5,3');
  t('list of 7 vertices: the last vertex left out', edges(0, 7) === '0,1,1,2,2,0,3,4,4,5,5,3');
  t('strip of 4 vertices', edges(1, 4) === '0,1,1,2,2,0,1,2,2,3,3,1');
  t('fan of 4 vertices', edges(2, 4) === '0,1,1,2,2,0,0,2,2,3,3,0');
  const o = mk();
  h.wireIndices.call(o, 0, 3);
  const a = o.c.r.wireIndex[0].buf;
  h.wireIndices.call(o, 0, 3 * 5000);
  t(
    'a larger draw grows the cached buffer, the old one freed after the submit',
    o.c.r.wireIndex[0].buf !== a && o.scratch[0] === a,
  );
}

// 3. cull distances
const { loadVkShader } = await import('../vendor/unkernel/_chunks/vk-shader.mjs');
const naga = await loadVkShader(fs.readFileSync('vendor/unkernel/kwvk-naga.wasm'));
const src = core.slice(core.indexOf('function cullToClip('), core.indexOf('function spirv1dTo2d('));
const cullToClip = new Function(`${src}; return cullToClip;`)();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kwvk-d3d9b-'));
const spv = (name, text) => {
  fs.writeFileSync(path.join(dir, name), text);
  execFileSync('glslangValidator', [
    '-V',
    '--target-env',
    'vulkan1.1',
    '-o',
    path.join(dir, name + '.spv'),
    path.join(dir, name),
  ]);
  return new Uint8Array(fs.readFileSync(path.join(dir, name + '.spv')));
};
const val = (code) => {
  fs.writeFileSync(path.join(dir, 'x.spv'), code);
  try {
    execFileSync('spirv-val', ['--target-env', 'vulkan1.1', path.join(dir, 'x.spv')], { stdio: 'pipe' });
    return true;
  } catch (e) {
    console.log(String(e.stderr));
    return false;
  }
};
const wgsl = (code, stage = 'vertex', extra = {}) => {
  try {
    return naga.translate(code, { stage, entryPoint: 'main', pushGroup: 1, features: ['clip-distances'], ...extra })
      .wgsl;
  } catch (e) {
    return 'ERROR ' + e.message;
  }
};
const cull = spv(
  'cull.vert',
  `#version 450
layout(location=0) in vec4 p;
out gl_PerVertex { vec4 gl_Position; float gl_CullDistance[2]; };
void main() { gl_Position = p; gl_CullDistance[0] = p.z; gl_CullDistance[1] = p.w; }`,
);
t('the translator refuses a cull distance as it is', wgsl(cull).startsWith('ERROR'));
const c2 = cullToClip(cull);
t('rewritten cull distance passes spirv-val', val(c2));
const w2 = wgsl(c2);
t(
  '... and translates to clip_distances',
  /@builtin\(clip_distances\) gl_CullDistance: array<f32, 2>/.test(w2) || console.log(w2),
);
const cullVar = spv(
  'cullvar.vert',
  `#version 450
layout(location=0) in vec4 p;
void main() { gl_Position = p; gl_CullDistance[0] = p.z; }`,
);
const c3 = cullToClip(cullVar);
t(
  "glslang's default gl_PerVertex (clip and cull members, cull used) passes spirv-val and translates",
  val(c3) && /clip_distances/.test(wgsl(c3)),
);
const both = spv(
  'both.vert',
  `#version 450
layout(location=0) in vec4 p;
out gl_PerVertex { vec4 gl_Position; float gl_ClipDistance[1]; float gl_CullDistance[1]; };
void main() { gl_Position = p; gl_ClipDistance[0] = p.x; gl_CullDistance[0] = p.z; }`,
);
t('clip and cull both used in one shader: left unchanged', cullToClip(both) === both);
const plain = spv('plain.vert', `#version 450\nlayout(location=0) in vec4 p;\nvoid main() { gl_Position = p; }`);
t('a shader without cull distances: unchanged', cullToClip(plain) === plain);
t('the renderer runs cullToClip on every shader module', core.includes('code = cullToClip(uboVec4('));

// 4. storage images without format
const sw = spv(
  'sw.comp',
  `#version 450
#extension GL_EXT_shader_image_load_formatted : enable
layout(local_size_x=1) in;
layout(set=0,binding=0) uniform writeonly image2D f;
layout(set=0,binding=1) uniform writeonly uimage2D u;
void main() { imageStore(f, ivec2(0), vec4(0.25)); imageStore(u, ivec2(0), uvec4(7)); }`,
);
const s1 = wgsl(sw, 'compute', { storageFormats: { '0.0': 'r32float', 0.1: 'r32uint' } });
t(
  'Unknown-format storage images typed by the bound views (r32float, r32uint)',
  /texture_storage_2d<r32float,write>/.test(s1) && /texture_storage_2d<r32uint,write>/.test(s1),
);
const s2 = wgsl(sw, 'compute', { storageFormats: { '0.0': 'rgba16float', 0.1: 'rg32uint' } });
t(
  '... another pair of formats gives another shader (rgba16float, rg32uint)',
  /texture_storage_2d<rgba16float,write>/.test(s2) && /texture_storage_2d<rg32uint,write>/.test(s2),
);
t('the renderer keeps one pipeline per format key (storageVariant)', /storageVariants\?\.get\(key\)/.test(core));
fs.rmSync(dir, { recursive: true, force: true });

console.log('=== SUMMARY ===');
console.log(`${ok} OK, ${fail} FAIL`);
console.log(fail ? 'RESULT FAIL' : 'RESULT OK');
process.exit(fail ? 1 : 0);
