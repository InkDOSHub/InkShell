const GL_VS = "attribute vec2 a_pos;varying vec2 v_uv;" + "void main(){v_uv=vec2((a_pos.x+1.0)*0.5,(1.0-a_pos.y)*0.5);gl_Position=vec4(a_pos,0.0,1.0);}";

const GL_FS = "precision highp float;varying vec2 v_uv;uniform sampler2D u_tex;uniform vec2 u_fmt;" + "void main(){vec4 c=texture2D(u_tex,v_uv);if(u_fmt.x>0.5)c=c.bgra;if(u_fmt.y>0.5)c.a=1.0;gl_FragColor=c;}";
const EMPTY = () => ({
	data: new Uint8Array(0),
	width: 0,
	height: 0
});

export function imageSize(image) {
	const i = image;
	const num = (v) => typeof v === "number" ? v : 0;
	return {
		width: i.displayWidth ?? i.videoWidth ?? i.naturalWidth ?? num(i.width),
		height: i.displayHeight ?? i.videoHeight ?? i.naturalHeight ?? num(i.height)
	};
}



function drawImage2D(ctx, commit) {
	const image = commit.image;
	if (!image) return;
	const { width, height, damage } = commit;
	const size = imageSize(image);
	if (size.width !== width || size.height !== height) {
		ctx.clearRect(0, 0, width, height);
		ctx.drawImage(image, 0, 0, width, height);
		return;
	}
	for (let i = 0; i < damage.length; i += 4) {
		const x = damage[i], y = damage[i + 1], w = damage[i + 2], h = damage[i + 3];
		ctx.clearRect(x, y, w, h);
		ctx.drawImage(image, x, y, w, h, x, y, w, h);
	}
}


function eachRect(commit, fn) {
	const { damage, format, stride } = commit;
	let off = 0;
	for (let i = 0; i < damage.length; i += 4) {
		const x = damage[i], y = damage[i + 1], w = damage[i + 2], h = damage[i + 3];
		if (format === "rgba") {
			fn(x, y, w, h, off);
			off += w * h * 4;
		} else {
			fn(x, y, w, h, y * stride + x * 4);
		}
	}
}

export function swizzleRect(src, off, stride, w, h, opaque, dst) {
	let d = 0;
	for (let r = 0; r < h; r++) {
		for (let s = off + r * stride, end = s + w * 4; s < end; s += 4, d += 4) {
			dst[d] = src[s + 2];
			dst[d + 1] = src[s + 1];
			dst[d + 2] = src[s];
			dst[d + 3] = opaque ? 255 : src[s + 3];
		}
	}
}
export function make2DPresenter(canvas) {
	
	
	const ctx = canvas.getContext("2d", { desynchronized: true });
	let tmp = new Uint8ClampedArray(0);
	return {
		kind: "2d",
		present(commit) {
			if (!ctx) return;
			if (commit.format === "gpu") return drawImage2D(ctx, commit);
			const { pixels, format, stride } = commit;
			eachRect(commit, (x, y, w, h, off) => {
				const n = w * h * 4;
				let view;
				if (format === "rgba") {
					view = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset + off, n);
				} else {
					if (tmp.length < n) tmp = new Uint8ClampedArray(n);
					view = tmp.subarray(0, n);
					swizzleRect(pixels, off, stride, w, h, format === "bgrx", view);
				}
				ctx.putImageData(new ImageData(view, w, h), x, y);
			});
		},
		readback() {
			if (!ctx) return EMPTY();
			const { width, height } = canvas;
			return {
				data: ctx.getImageData(0, 0, width, height).data,
				width,
				height
			};
		},
		dispose() {}
	};
}
function compileShader(gl, type, src, log) {
	const sh = gl.createShader(type);
	if (!sh) return null;
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
		log(`gl shader: ${gl.getShaderInfoLog(sh)}`);
		gl.deleteShader(sh);
		return null;
	}
	return sh;
}

export function makeGLPresenter(canvas, log, onLost) {
	const attrs = {
		alpha: true,
		premultipliedAlpha: false,
		antialias: false,
		depth: false,
		stencil: false,
		preserveDrawingBuffer: false
	};
	let ctx = null;
	try {
		ctx = canvas.getContext("webgl2", attrs) || canvas.getContext("webgl", attrs);
	} catch {
		ctx = null;
	}
	if (!ctx) return null;
	const gl = ctx;
	const vs = compileShader(gl, gl.VERTEX_SHADER, GL_VS, log);
	const fs = compileShader(gl, gl.FRAGMENT_SHADER, GL_FS, log);
	if (!vs || !fs) return null;
	const prog = gl.createProgram();
	gl.attachShader(prog, vs);
	gl.attachShader(prog, fs);
	gl.linkProgram(prog);
	gl.deleteShader(vs);
	gl.deleteShader(fs);
	if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
		log(`gl link: ${gl.getProgramInfoLog(prog)}`);
		gl.deleteProgram(prog);
		return null;
	}
	const quad = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, quad);
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
		-1,
		-1,
		1,
		-1,
		-1,
		1,
		1,
		1
	]), gl.STATIC_DRAW);
	const aPos = gl.getAttribLocation(prog, "a_pos");
	const uTex = gl.getUniformLocation(prog, "u_tex");
	const uFmt = gl.getUniformLocation(prog, "u_fmt");
	const gl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
	const tex = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, tex);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
	gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
	let texW = 0, texH = 0, lost = false;
	let texBgr = false, opaque = false;
	let texImage = false;
	let repack = new Uint8Array(0);
	const draw = () => {
		gl.viewport(0, 0, texW, texH);
		gl.useProgram(prog);
		gl.bindBuffer(gl.ARRAY_BUFFER, quad);
		gl.enableVertexAttribArray(aPos);
		gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.uniform1i(uTex, 0);
		gl.uniform2f(uFmt, texBgr ? 1 : 0, opaque ? 1 : 0);
		gl.disable(gl.BLEND);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	};
	const dead = () => lost || gl.isContextLost();
	const p = {
		kind: gl2 ? "webgl2" : "webgl",
		present(commit) {
			if (dead()) return;
			const { width, height, pixels, format, stride } = commit;
			gl.bindTexture(gl.TEXTURE_2D, tex);
			if (format === "gpu") {
				
				
				
				const image = commit.image;
				if (!image) return;
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
				texW = width;
				texH = height;
				texBgr = false;
				opaque = false;
				texImage = true;
				draw();
				return;
			}
			const bgr = format !== "rgba";
			
			
			
			
			if (texW !== width || texH !== height || texBgr !== bgr || texImage) {
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
				texW = width;
				texH = height;
				texBgr = bgr;
				texImage = false;
			}
			opaque = format === "bgrx";
			
			const rowLength = bgr && gl2 && stride % 4 === 0 ? stride / 4 : 0;
			if (rowLength) gl.pixelStorei(gl.UNPACK_ROW_LENGTH, rowLength);
			eachRect(commit, (x, y, w, h, off) => {
				
				
				
				if (!(x >= 0 && y >= 0 && x + w <= width && y + h <= height)) return;
				let src;
				if (!bgr) {
					src = pixels.subarray(off, off + w * h * 4);
				} else if (rowLength) {
					src = pixels.subarray(off, off + (h - 1) * stride + w * 4);
				} else {
					const n = w * h * 4;
					if (repack.length < n) repack = new Uint8Array(n);
					for (let r = 0; r < h; r++) repack.set(pixels.subarray(off + r * stride, off + r * stride + w * 4), r * w * 4);
					src = repack.subarray(0, n);
				}
				try {
					gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, src);
				} catch (e) {
					
					
					if (!(src.buffer instanceof ArrayBuffer) && e instanceof TypeError) {
						gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, src.slice());
					} else throw e;
				}
			});
			if (rowLength) gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
			draw();
		},
		readback() {
			if (dead() || !texW) return EMPTY();
			
			
			
			draw();
			const data = new Uint8Array(texW * texH * 4);
			gl.readPixels(0, 0, texW, texH, gl.RGBA, gl.UNSIGNED_BYTE, data);
			return {
				data,
				width: texW,
				height: texH
			};
		},
		dispose() {
			try {
				gl.deleteTexture(tex);
				gl.deleteProgram(prog);
				gl.deleteBuffer(quad);
				const ext = gl.getExtension("WEBGL_lose_context");
				if (ext) ext.loseContext();
			} catch {}
		}
	};
	
	
	canvas.addEventListener("webglcontextlost", (e) => {
		e.preventDefault();
		lost = true;
		onLost();
	}, false);
	return p;
}








export function probeWebGL(log) {
	if (typeof navigator !== "undefined" && /headless/i.test(navigator.userAgent || "")) {
		log("headless browser → GL probe skipped, 2d present");
		return false;
	}
	try {
		const cached = sessionStorage.getItem("wland.glhw");
		if (cached === "1" || cached === "0") return cached === "1";
	} catch {}
	let ok = false;
	try {
		const probe = document.createElement("canvas");
		const gl = probe.getContext("webgl2") || probe.getContext("webgl");
		if (gl) {
			const dbg = gl.getExtension("WEBGL_debug_renderer_info");
			const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
			const software = /swiftshader|software|llvmpipe|basic render|microsoft basic|paravirtual|mesa offscreen/i.test(renderer);
			const hardware = /nvidia|geforce|amd|radeon|intel|iris|apple|mali|adreno|powervr|vivante|angle metal|angle \(apple|angle \(nvidia|angle \(amd|angle \(intel|direct3d|opengl \(/i.test(renderer);
			ok = !software && hardware;
			log(`webgl probe: "${renderer || "(renderer hidden)"}" → ${ok ? "hardware, GL present ON" : "no hardware signal, 2d present"}`);
			const ext = gl.getExtension("WEBGL_lose_context");
			if (ext) ext.loseContext();
		} else {
			log("webgl probe: no context → 2d present");
		}
	} catch (e) {
		log(`webgl probe failed: ${e.message} → 2d present`);
	}
	try {
		sessionStorage.setItem("wland.glhw", ok ? "1" : "0");
	} catch {}
	return ok;
}
