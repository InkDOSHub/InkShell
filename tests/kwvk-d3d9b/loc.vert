#version 450
// KWVK-7A: vertex inputs and an output past WebGPU's 16 locations (as DXVK's D3D9 numbers them); the renderer renumbers them
layout(location = 20) in vec2 pos;
layout(location = 17) in vec4 col;
layout(location = 18) out vec4 vcol;
void main() { gl_Position = vec4(pos, 0.0, 1.0); vcol = col; }
