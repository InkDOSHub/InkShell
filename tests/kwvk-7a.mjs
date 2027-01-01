// KWVK-7A (path D row 7a, docs/briefs/DX9.md): dense shader locations per graphics pipeline, unit checks, no browser.
// DXVK's D3D9 numbers vertex inputs (and vertex outputs / fragment inputs) by global linker slots, up to 32; WebGPU takes
// locations below maxVertexAttributes (16) and maxInterStageShaderVariables (16). The renderer
// (vendor/unkernel/_chunks/core.mjs, patched by tools/patch-unkernel-vk.mjs) renumbers them per pipeline:
// 1. a vertex shader with inputs at 16, 17, 18-19 (mat2), 20 and outputs at 17, 20 (fragment inputs 17, 20): the inputs
//    map to 0..4, the outputs and fragment inputs to 0..1; the rewritten SPIR-V passes spirv-val and the page's translator
//    (kwvk-naga.wasm) gives WGSL with no location of 16 or more;
// 2. graphicsPipeline's vertex state: the attributes take the new locations, one no input reads is dropped;
// 3. a pipeline within the limits is left as it was (no options, same attributes);
// 4. a pipeline with 17 vertex inputs is refused with a clear error.
// needs glslangValidator and spirv-val (apt: glslang-tools spirv-tools).   run: node tests/kwvk-7a.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
let ok = 0,
  fail = 0;
const t = (n, c, info = '') => {
  console.log((c ? 'OK   ' : 'FAIL ') + n + (info ? ` (${info})` : ''));
  c ? ok++ : fail++;
};
const core = fs.readFileSync('vendor/unkernel/_chunks/core.mjs', 'utf8');
const src = core.slice(core.indexOf('function shaderLocations('), core.indexOf('function fragmentInputs('));
const L = new Function(
  `${src}; return { shaderLocations, denseLocations, remapLocations, pipelineLocations, relinkLocations };`,
)();
const gsrc = core.slice(
  core.indexOf('function graphicsPipeline(c, msg) {'),
  core.indexOf('async function readTexture('),
);
const graphicsPipeline = new Function(
  'vkFormat',
  'VkResultError',
  'pipelineVariant',
  `${gsrc}; return graphicsPipeline;`,
)(
  (f) => ({ vtx: { 103: 'float32x2', 37: 'unorm8x4', 100: 'float32', 109: 'float32x4' }[f] }),
  Error,
  () => {},
);
const { loadVkShader } = await import('../vendor/unkernel/_chunks/vk-shader.mjs');
const naga = await loadVkShader(fs.readFileSync('vendor/unkernel/kwvk-naga.wasm'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kwvk-7a-'));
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
const wgsl = (code, stage) => {
  try {
    return naga.translate(code, { stage, entryPoint: 'main', pushGroup: 1 }).wgsl;
  } catch (e) {
    return 'ERROR ' + e.message;
  }
};
const locs = (w) => [...w.matchAll(/@location\((\d+)\)/g)].map((m) => +m[1]);

// 1. the SPIR-V rewrite
const vs = spv(
  'a.vert',
  `#version 450
layout(location = 16) in vec4 a;
layout(location = 17) in vec4 b;
layout(location = 18) in mat2 m;
layout(location = 20) in vec2 p;
layout(location = 17) out vec4 ob;
layout(location = 20) out vec2 op;
void main() { gl_Position = a + vec4(m * p, 0.0, 1.0); ob = b; op = p; }`,
);
const fsh = spv(
  'a.frag',
  `#version 450
layout(location = 17) in vec4 ob;
layout(location = 20) in vec2 op;
layout(location = 0) out vec4 o;
void main() { o = ob + vec4(op, 0.0, 0.0); }`,
);
const sl = L.shaderLocations(vs);
t(
  'vertex inputs found with their spans (mat2 = 2)',
  JSON.stringify([...sl.in].sort((x, y) => x[0] - y[0])) === '[[16,1],[17,1],[18,2],[20,1]]',
  JSON.stringify(sl.in),
);
t('vertex outputs found', JSON.stringify(sl.out) === '[[17,1],[20,1]]', JSON.stringify(sl.out));
const objs = new Map([
  [1, { t: 'shader', code: vs }],
  [2, { t: 'shader', code: fsh }],
]);
const c = { objs, dev: { limits: { maxVertexAttributes: 16, maxInterStageShaderVariables: 16 } } };
const msg = {
  stages: [
    { stage: 1, module: 1 },
    { stage: 16, module: 2 },
  ],
};
const pl = L.pipelineLocations(c, msg);
t(
  'vertex inputs 16-20 -> 0..4',
  JSON.stringify(pl?.vertex?.locIn) === '{"16":0,"17":1,"18":2,"19":3,"20":4}',
  JSON.stringify(pl?.vertex?.locIn),
);
t(
  'vertex outputs and fragment inputs 17, 20 -> 0, 1',
  JSON.stringify(pl?.io) === '{"17":0,"20":1}',
  JSON.stringify(pl?.io),
);
t('the fragment stage gets the same map', JSON.stringify(pl?.fragment?.locIn) === JSON.stringify(pl?.io));
let v2 = L.remapLocations(vs, 1, pl.vertex.locIn);
v2 = L.remapLocations(v2, 3, pl.vertex.locOut);
const f2 = L.remapLocations(fsh, 1, pl.fragment.locIn);
t('rewritten vertex shader passes spirv-val', val(v2));
t('rewritten fragment shader passes spirv-val', val(f2));
t('the original SPIR-V is not changed', JSON.stringify(L.shaderLocations(vs).in) === JSON.stringify(sl.in));
const wv = wgsl(v2, 'vertex'),
  wf = wgsl(f2, 'fragment');
t(
  'vertex WGSL: locations 0-4 in, 0-1 out, none of 16 or more',
  JSON.stringify(locs(wv).sort()) === '[0,0,1,1,2,3,4]',
  wv.startsWith('ERROR') ? wv : JSON.stringify(locs(wv)),
);
t(
  'fragment WGSL: locations 0, 1 in (and colour 0 out)',
  JSON.stringify(locs(wf).sort()) === '[0,0,1]',
  wf.startsWith('ERROR') ? wf : JSON.stringify(locs(wf)),
);

t(
  'relink keys follow the new locations',
  JSON.stringify(L.relinkLocations({ 17: 'flat', 20: 'perspective, center' }, pl.io)) ===
    '{"0":"flat","1":"perspective, center"}',
);

// 2. the vertex state
const stages = [{ kind: 'vertex', opts: pl.vertex, mod: {} }];
const gc = { get: () => ({ setLayouts: [] }), stages: () => stages, pipelineLayout: () => ({}), objs: new Map() };
const vi = {
  vertexBindingDescriptions: [
    { binding: 0, stride: 24, inputRate: 0 },
    { binding: 1, stride: 8, inputRate: 0 },
  ],
  vertexAttributeDescriptions: [
    { location: 16, binding: 0, format: 109, offset: 0 },
    { location: 17, binding: 0, format: 37, offset: 16 },
    { location: 18, binding: 0, format: 103, offset: 20 },
    { location: 19, binding: 1, format: 103, offset: 0 },
    { location: 20, binding: 1, format: 103, offset: 0 },
    { location: 25, binding: 1, format: 100, offset: 4 },
  ],
};
const gp = graphicsPipeline(gc, { layout: 1, vertexInputState: vi, stages: msg.stages });
const got = gp.buffers
  .map((b) => b.desc.attributes.map((a) => `${a.shaderLocation}@${a.offset}`).join(','))
  .join(' | ');
t('attributes 16-20 take locations 0-4, the unread one (25) is dropped', got === '0@0,1@16,2@20 | 3@0,4@0', got);

// 3. within the limits: unchanged
const vsLow = spv(
  'b.vert',
  'layout(location = 0) in vec4 a;\nlayout(location = 3) in vec4 b;\nlayout(location = 15) out vec4 o;\nvoid main() { gl_Position = a; o = b; }'.replace(
    /^/,
    '#version 450\n',
  ),
);
objs.set(3, { t: 'shader', code: vsLow });
t(
  'a pipeline within the limits gets no options',
  L.pipelineLocations(c, { stages: [{ stage: 1, module: 3 }] }) === undefined,
);
const gp2 = graphicsPipeline(
  { ...gc, stages: () => [{ kind: 'vertex', opts: {}, mod: {} }] },
  { layout: 1, vertexInputState: vi, stages: [] },
);
const got2 = gp2.buffers.map((b) => b.desc.attributes.map((a) => a.shaderLocation).join(',')).join(' | ');
t('its attributes keep their locations', got2 === '16,17,18 | 19,20,25', got2);

// 4. too many
const many = Array.from({ length: 17 }, (_, i) => `layout(location = ${i + 4}) in vec4 a${i};`).join('\n');
const sum = Array.from({ length: 17 }, (_, i) => `a${i}`).join(' + ');
objs.set(4, { t: 'shader', code: spv('c.vert', `#version 450\n${many}\nvoid main() { gl_Position = ${sum}; }`) });
let why = '';
try {
  L.pipelineLocations(c, { stages: [{ stage: 1, module: 4 }] });
} catch (e) {
  why = e.message;
}
t(
  '17 vertex inputs: refused with a clear error',
  why === "vertex shader inputs use 17 locations, more than WebGPU's limit of 16",
  why,
);

// 5. wired into the renderer
t(
  'stages() computes the maps per pipeline',
  core.includes('const locs = pipelineLocations(this, msg);') &&
    core.includes('if (locs?.[kind]) Object.assign(opts, locs[kind]);'),
);
t(
  'translate() rewrites the SPIR-V before the translator',
  core.includes('if (locIn) code = remapLocations(code, 1, locIn);') &&
    core.includes('res = this.r.shaders.translate(code, topts);'),
);
t(
  'relink keys follow the new fragment input locations',
  core.includes('opts.relink = relinkLocations(fm.inputs, locs?.io);'),
);
fs.rmSync(dir, { recursive: true, force: true });
console.log('\n=== SUMMARY ===');
console.log(`KWVK-7A unit checks: ${fail ? 'FAIL' : 'OK'} (${ok}/${ok + fail})`);
process.exit(fail ? 1 : 0);
