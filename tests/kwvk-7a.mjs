// KWVK-7A (path D row 7a, docs/briefs/DX9.md): dense shader locations per graphics pipeline, unit checks, no browser.
// DXVK's D3D9 numbers vertex inputs (and vertex outputs / fragment inputs) by global linker slots, up to 32; WebGPU takes
// locations below maxVertexAttributes (16) and maxInterStageShaderVariables (16). The renderer
// (vendor/unkernel/_chunks/core.mjs, patched by tools/patch-unkernel-vk.mjs) renumbers them per pipeline:
// 1. a vertex shader with inputs at 16, 17, 18-19 (mat2), 20 and outputs at 17, 20 (fragment inputs 17, 20): the inputs
//    map to 0..4, the outputs and fragment inputs to 0..1; the rewritten SPIR-V passes spirv-val and the page's translator
//    (kwvk-naga.wasm) gives WGSL with no location of 16 or more;
// 2. graphicsPipeline's vertex state: the attributes take the new locations, one no input reads is dropped;
// 3. a pipeline within the limits is left as it was (no options, same attributes);
// 4. a pipeline with 17 vertex inputs is refused with a clear error;
// 5. 18 inputs declared at 0-17, 10 read (one only in a called function): the 8 unread leave the interface and their
//    attributes are dropped, the 10 map to 0..9;
// 6. DXVK's fixed-function shape: 18 inputs all read, 16 of them (14 vec4, 2 float) on the stride-0 dummy binding 16 at
//    offset 0: they merge into one input per type, 4 inputs in all (locations kept, all below 16);
// 7. DXVK's fixed-function pipeline as run: 11 inputs at 0, 1, 4-12, and 18 attributes at 0-17: the attributes with no
//    input (2, 3, 13-17) are dropped, the inputs keep their locations.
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
const src = core.slice(core.indexOf('function idOperands('), core.indexOf('function fragmentInputs('));
const L = new Function(
  `${src}; return { shaderLocations, denseLocations, remapLocations, pipelineLocations, relinkLocations, trimInputs };`,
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

// 5. 18 declared, 10 read
const trimmed = (code, o) => L.remapLocations(L.trimInputs(code, o.inDrop, o.inAlias), 1, o.locIn);
const decl18 = (ty) => Array.from({ length: 18 }, (_, i) => `layout(location = ${i}) in ${ty(i)} a${i};`).join('\n');
const vs5 = spv(
  'e.vert',
  `#version 450\n${decl18(() => 'vec4')}\nvec4 f() { return a9; }\n` +
    `void main() { gl_Position = a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8 + f(); }`,
);
objs.set(5, { t: 'shader', code: vs5 });
const sl5 = L.shaderLocations(vs5);
t(
  '18 inputs declared, 10 read',
  sl5.vars.length === 18 && sl5.vars.filter((v) => v[4]).length === 10,
  JSON.stringify(sl5.vars),
);
const vi5 = {
  vertexBindingDescriptions: [
    { binding: 0, stride: 16, inputRate: 0 },
    { binding: 16, stride: 0, inputRate: 0 },
  ],
  vertexAttributeDescriptions: Array.from({ length: 18 }, (_, i) => ({
    location: i,
    binding: i ? 16 : 0,
    format: 109,
    offset: 0,
  })),
};
let pl5,
  why5 = '';
try {
  pl5 = L.pipelineLocations(c, { stages: [{ stage: 1, module: 5 }], vertexInputState: vi5 });
} catch (e) {
  why5 = e.message;
}
t(
  '18 declared, 10 read: OK, inputs 0-9 keep 0-9, 8 dropped',
  JSON.stringify(pl5?.vertex?.locIn) ===
    JSON.stringify(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, i]))) &&
    pl5.vertex.inDrop.length === 8 &&
    !Object.keys(pl5.vertex.inAlias).length,
  why5 || JSON.stringify(pl5),
);
const v5 = pl5 && trimmed(vs5, pl5.vertex);
t('the trimmed shader passes spirv-val', !!v5 && val(v5));
const w5 = v5 ? wgsl(v5, 'vertex') : 'ERROR';
t(
  'its WGSL has inputs 0-9 only',
  JSON.stringify(locs(w5).sort((x, y) => x - y)) === '[0,1,2,3,4,5,6,7,8,9]',
  w5.startsWith('ERROR') ? w5 : JSON.stringify(locs(w5)),
);
const gp5 = graphicsPipeline(
  { ...gc, stages: () => [{ kind: 'vertex', opts: pl5?.vertex || {}, mod: {} }] },
  { layout: 1, vertexInputState: vi5, stages: [] },
);
const got5 = gp5.buffers.map((b) => b.desc.attributes.map((a) => a.shaderLocation).join(',')).join(' | ');
t('attributes of the unread inputs are dropped', got5 === '0 | 1,2,3,4,5,6,7,8,9', got5);

// 6. DXVK's fixed-function shape: all 18 read, 16 on the dummy binding
const vs6 = spv(
  'f.vert',
  `#version 450\n${decl18((i) => (i === 14 || i === 15 ? 'float' : 'vec4'))}\nvoid main() { gl_Position = ` +
    Array.from({ length: 18 }, (_, i) => (i === 14 || i === 15 ? `vec4(a${i})` : `a${i}`)).join(' + ') +
    '; }',
);
objs.set(6, { t: 'shader', code: vs6 });
const vi6 = {
  vertexBindingDescriptions: vi5.vertexBindingDescriptions,
  vertexAttributeDescriptions: Array.from({ length: 18 }, (_, i) =>
    i === 12
      ? { location: 12, binding: 0, format: 37, offset: 16 }
      : { location: i, binding: i ? 16 : 0, format: 109, offset: 0 },
  ),
};
let pl6,
  why6 = '';
try {
  pl6 = L.pipelineLocations(c, { stages: [{ stage: 1, module: 6 }], vertexInputState: vi6 });
} catch (e) {
  why6 = e.message;
}
t(
  'dummy-binding inputs merge: 4 inputs (0, 1 = the vec4s, 12, 14 = the floats), locations kept',
  JSON.stringify(pl6?.vertex?.locIn) === '{"0":0,"1":1,"12":12,"14":14}' &&
    Object.keys(pl6.vertex.inAlias).length === 14,
  why6 || JSON.stringify(pl6?.vertex),
);
const v6 = pl6 && trimmed(vs6, pl6.vertex);
t('the merged shader passes spirv-val', !!v6 && val(v6));
const w6 = v6 ? wgsl(v6, 'vertex') : 'ERROR';
t(
  'its WGSL has inputs 0, 1, 12, 14 only',
  JSON.stringify(locs(w6).sort((x, y) => x - y)) === '[0,1,12,14]',
  w6.startsWith('ERROR') ? w6 : JSON.stringify(locs(w6)),
);
const gp6 = graphicsPipeline(
  { ...gc, stages: () => [{ kind: 'vertex', opts: pl6?.vertex || {}, mod: {} }] },
  { layout: 1, vertexInputState: vi6, stages: [] },
);
const got6 = gp6.buffers
  .map((b) => b.desc.attributes.map((a) => `${a.shaderLocation}@${a.offset}`).join(','))
  .join(' | ');
t('one attribute per merged group is kept', got6 === '0@0,12@16 | 1@0,14@0', got6);

// 7. DXVK's fixed-function pipeline as run
const ffIn = [0, 1, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const vs7 = spv(
  'g.vert',
  `#version 450\n${ffIn.map((l) => `layout(location = ${l}) in vec4 a${l};`).join('\n')}\n` +
    `void main() { gl_Position = ${ffIn.map((l) => `a${l}`).join(' + ')}; }`,
);
objs.set(7, { t: 'shader', code: vs7 });
const vi7 = {
  vertexBindingDescriptions: [
    { binding: 0, stride: 20, inputRate: 0 },
    { binding: 16, stride: 0, inputRate: 0 },
  ],
  vertexAttributeDescriptions: Array.from({ length: 18 }, (_, i) =>
    i === 12
      ? { location: 12, binding: 0, format: 37, offset: 16 }
      : { location: i, binding: i ? 16 : 0, format: 109, offset: 0 },
  ),
};
let pl7,
  why7 = '';
try {
  pl7 = L.pipelineLocations(c, { stages: [{ stage: 1, module: 7 }], vertexInputState: vi7 });
} catch (e) {
  why7 = e.message;
}
t(
  'fixed-function: the inputs keep their locations, nothing trimmed',
  JSON.stringify(pl7?.vertex) === JSON.stringify({ locIn: Object.fromEntries(ffIn.map((l) => [l, l])) }),
  why7 || JSON.stringify(pl7?.vertex),
);
const gp7 = graphicsPipeline(
  { ...gc, stages: () => [{ kind: 'vertex', opts: pl7?.vertex || {}, mod: {} }] },
  { layout: 1, vertexInputState: vi7, stages: [] },
);
const got7 = gp7.buffers.map((b) => b.desc.attributes.map((a) => a.shaderLocation).join(',')).join(' | ');
t('fixed-function: attributes 2, 3, 13-17 dropped', got7 === '0,12 | 1,4,5,6,7,8,9,10,11', got7);

// 8. wired into the renderer
t(
  'stages() computes the maps per pipeline',
  core.includes('const locs = pipelineLocations(this, msg);') &&
    core.includes('if (locs?.[kind]) Object.assign(opts, locs[kind]);'),
);
t(
  'translate() rewrites the SPIR-V before the translator',
  core.includes('if (inDrop) code = trimInputs(code, inDrop, inAlias);') &&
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
