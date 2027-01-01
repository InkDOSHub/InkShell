#version 450
// KWVK-D3D9-B: the same triangle with one cull distance from a push constant (< 0 at every vertex: the triangle is dropped)
layout(push_constant) uniform PC { float cull; } pc;
const vec2 P[3] = vec2[](vec2(-0.8, -0.8), vec2(0.8, -0.8), vec2(0.0, 0.8));
void main() { gl_Position = vec4(P[gl_VertexIndex % 3], 0.0, 1.0); gl_CullDistance[0] = pc.cull; }
