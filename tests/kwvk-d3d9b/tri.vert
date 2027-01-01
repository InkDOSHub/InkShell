#version 450
// KWVK-D3D9-B: one triangle from gl_VertexIndex (no vertex buffer). Pixels of a 32x32 target: (3.2,3.2) (28.8,3.2) (16,28.8)
const vec2 P[3] = vec2[](vec2(-0.8, -0.8), vec2(0.8, -0.8), vec2(0.0, 0.8));
void main() { gl_Position = vec4(P[gl_VertexIndex % 3], 0.0, 1.0); gl_PointSize = 1.0; }
