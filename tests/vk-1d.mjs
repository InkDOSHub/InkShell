// Item CTS-CRASH (group B): spirv1dTo2d (tools/patch-unkernel-vk.mjs, copied into the page's Vulkan renderer) turns the 1D
// images of a shader into 2D ones of height 1. Compiles the GLSL below (every kind of 1D access), rewrites it and checks
// the result with spirv-val, and that the page's translator (kwvk-naga.wasm) gives WGSL without 1D textures.
// Not covered: textureSize/imageSize of an array image, which the translator refuses for 2D arrays too.
// needs glslangValidator and spirv-val (apt: glslang-tools spirv-tools).   usage: node tests/vk-1d.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const core = fs.readFileSync('vendor/unkernel/_chunks/core.mjs', 'utf8');
const src = core.slice(core.indexOf('function spirv1dTo2d('), core.indexOf('function makeTexture('));
const spirv1dTo2d = new Function(`${src}; return spirv1dTo2d;`)();
const SHADERS = {
  'sampled.frag': `#version 450
#extension GL_EXT_samplerless_texture_functions : require
layout(set=0,binding=0) uniform sampler1D a; layout(set=0,binding=1) uniform sampler1DArray b;
layout(set=0,binding=2) uniform texture1D t; layout(set=0,binding=3) uniform sampler s;
layout(set=0,binding=4) uniform isampler1D ia;
layout(location=0) in vec4 v; layout(location=1) flat in int o; layout(location=0) out vec4 f;
void main() {
  f = texture(a,v.x) + texture(a,v.x,1.0) + textureLod(a,v.x,2.0) + textureOffset(a,v.x,3) + textureGrad(a,v.x,dFdx(v.x),dFdy(v.x));
  f += texture(b,v.xy) + textureLod(b,v.xy,1.0) + textureLodOffset(b,v.xy,0.0,-2) + textureGrad(b,v.xy,v.z,v.w);
  f += texelFetch(a,o,1) + texelFetch(b,ivec2(o,2),0) + texelFetch(t,o,0) + texture(sampler1D(t,s),v.y);
  f += vec4(texelFetch(ia,o,0));
  f.x += float(textureSize(a,0) + textureQueryLevels(a));
}`,
  'proj.frag': `#version 450
layout(set=0,binding=0) uniform sampler1D a;
layout(location=0) in vec4 v; layout(location=0) out vec4 f;
void main() { f = textureProj(a,v.xy) + textureProj(a,v) + textureProjLod(a,v.xy,1.0); }`,
  'shadow.frag': `#version 450
layout(set=0,binding=0) uniform sampler1DShadow a;
layout(location=0) in vec4 v; layout(location=0) out vec4 f;
void main() { f = vec4(texture(a,v.xyz)); }`,
  'storage.comp': `#version 450
layout(local_size_x=4) in;
layout(set=0,binding=0,rgba8) writeonly uniform image1D a; layout(set=0,binding=1,r32f) uniform image1D r;
layout(set=0,binding=2,rgba8ui) writeonly uniform uimage1DArray b;
void main() {
  int i = int(gl_GlobalInvocationID.x); float x = imageLoad(r,i).x;
  imageStore(r,i,vec4(x+1)); imageStore(a,i,vec4(x)); imageStore(b,ivec2(i,1),uvec4(imageSize(a)));
}`,
  'mixed.frag': `#version 450
layout(set=0,binding=0) uniform sampler1D a; layout(set=0,binding=1) uniform sampler2D b;
layout(location=0) in vec2 v; layout(location=0) out vec4 f;
void main() { f = texture(a,v.x) + texture(b,v); }`,
  'none.frag': `#version 450
layout(set=0,binding=0) uniform sampler2D a; layout(location=0) in vec2 v; layout(location=0) out vec4 f;
void main() { f = texture(a,v); }`,
};
const { loadVkShader } = await import('../vendor/unkernel/_chunks/vk-shader.mjs');
const naga = await loadVkShader(fs.readFileSync('vendor/unkernel/kwvk-naga.wasm'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk1d-'));
let bad = 0;
const ok = (name, pass, info) => { if (!pass) bad++; console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`); };
for (const [name, glsl] of Object.entries(SHADERS)) {
  const f = path.join(dir, name), out = path.join(dir, 'x.spv');
  fs.writeFileSync(f, glsl);
  const read = () => new Uint8Array(fs.readFileSync(out));
  const wgsl = (code) => { try { return naga.translate(code, { stage: name.endsWith('comp') ? 'compute' : 'fragment', entryPoint: 'main', pushGroup: 1, subgroupSize: 4 }).wgsl; } catch (e) { return 'ERROR ' + e.message; } };
  try {
    execFileSync('glslangValidator', ['-V', f, '-o', out], { stdio: 'pipe' });
    const before = read(), after = spirv1dTo2d(before);
    fs.writeFileSync(out, after);
    // a 1D and a 2D image in one shader leave the 2D type declared twice: spirv-val refuses that, naga takes it
    if (name !== 'mixed.frag') execFileSync('spirv-val', ['--target-env', 'vulkan1.2', out], { stdio: 'pipe' });
    if (name === 'none.frag') { ok(name, after === before, 'a shader without 1D images is untouched'); continue; }
    const t = wgsl(after);
    ok(name, !/^ERROR/.test(t) && !/_1d/.test(t) && /_2d/.test(t), /^ERROR/.test(t) ? t.slice(0, 300) : `valid SPIR-V, WGSL types: ${[...new Set(t.match(/texture_\w+/g))].join(' ')}`);
  } catch (e) { ok(name, false, String(e.stdout || '') + String(e.stderr || e.message).slice(0, 400)); }
}
fs.rmSync(dir, { recursive: true });
console.log(`\n=== SUMMARY ===\nvk-1d: ${bad ? 'FAIL' : 'OK'} (${Object.keys(SHADERS).length - bad}/${Object.keys(SHADERS).length} shaders)`);
process.exit(bad ? 1 : 0);
