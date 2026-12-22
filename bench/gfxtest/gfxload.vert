#version 450
layout(set = 0, binding = 0) uniform A { vec4 a[16]; };
layout(set = 1, binding = 0) uniform B { vec4 b[16]; };
layout(push_constant) uniform P { vec4 p[4]; };
layout(location = 0) out vec4 c;
void main() {
	vec2 v = vec2(gl_VertexIndex & 1, gl_VertexIndex >> 1);
	gl_Position = vec4(a[0].xy + v * a[0].z, 0, 1);
	c = vec4(fract((b[3].x + p[0].x) * 0.01), v, 1);
}
