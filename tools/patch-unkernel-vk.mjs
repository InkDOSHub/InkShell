// Item ICD-BIN: small patch of the vendored SDK's Vulkan renderer (vendor/unkernel/_chunks/core.mjs). The guest ICD
// (vendor/kwvk-icd, vk-bin.patch) can send vkQueueSubmit's recorded commands as binary records in the frame's binary
// part ({"op":"vkQueueSubmit","cmdsBin":1}) instead of a JSON array: GZDoom's busy scenes wrote ~1 MB of JSON a frame.
// Patch: hello's reply says "cmdsBin":1 (the ICD sends binary only then; an older page gets JSON as before), and
// vkQueueSubmit decodes the records into the same command objects the JSON gave, so the rest of the renderer is unchanged.
// Record: u16 op, u16 0, u32 len, len bytes, zeros to a multiple of 4; little endian. Op 1 = one command's JSON object;
// 2-10 = the commands a frame has most of (fields in decodeCmdsBin, the same order as the ICD's rec() writers).
// usage: node tools/patch-unkernel-vk.mjs <core.mjs>   (called by tools/vendor-unkernel.sh; each anchor must match once)
import fs from 'node:fs';
const f = process.argv[2];
let s = fs.readFileSync(f, 'utf8');
const once = (from, to) => {
  const n = s.split(from).length - 1;
  if (n !== 1) { console.error(`patch-unkernel-vk: anchor matched ${n} times: ${from.slice(0, 60)}`); process.exit(1); }
  s = s.replace(from, () => to);
};
once('\t\t\tsubgroupSize: c.subgroupSize,\n\t\t\t...c.token ?', '\t\t\tsubgroupSize: c.subgroupSize,\n\t\t\tcmdsBin: 1,\n\t\t\t...c.token ?');
once('\tvkQueueSubmit(c, msg) {\n\t\tc.stats.submits++;', '\tvkQueueSubmit(c, msg, bin) {\n\t\tc.stats.submits++;\n\t\tconst cmds = msg.cmdsBin ? decodeCmdsBin(c, bin) : msg.cmds || [];');
once('\t\t\tdone = runSubmit(c, msg.cmds || []);', '\t\t\tdone = runSubmit(c, cmds);');
once('function runSubmit(c, cmds) {', `const CMDS_BIN_DEC = new TextDecoder();
function decodeCmdsBin(c, bin) {
	const t0 = performance.now();
	if (!(bin instanceof Uint8Array)) bin = new Uint8Array(0);
	const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
	const end = bin.byteLength;
	const out = [];
	const u = (o) => dv.getUint32(o, true);
	const q = (o) => dv.getUint32(o, true) + dv.getUint32(o + 4, true) * 4294967296;
	let p = 0;
	while (p < end) {
		if (end - p < 8) throw new VkDeviceLost("cmdsBin: a record header past the end");
		const op = dv.getUint16(p, true), len = u(p + 4), a = p + 8;
		if (len > end - a) throw new VkDeviceLost(\`cmdsBin: record \${op} (\${len} bytes) past the end\`);
		const need = (n) => {
			if (n > len) throw new VkDeviceLost(\`cmdsBin: record \${op} is \${len} bytes, needs \${n}\`);
		};
		let k;
		switch (op) {
			case 1:
				k = normalize(JSON.parse(CMDS_BIN_DEC.decode(bin.subarray(a, a + len))));
				break;
			case 2:
				need(8);
				k = { c: "vkCmdBindPipeline", pipelineBindPoint: u(a), pipeline: u(a + 4) };
				break;
			case 3: {
				need(20);
				const n = u(a + 12), nd = u(a + 16);
				need(20 + 4 * (n + nd));
				const sets = new Array(n), dyn = new Array(nd);
				for (let i = 0; i < n; i++) sets[i] = u(a + 20 + 4 * i);
				for (let i = 0; i < nd; i++) dyn[i] = u(a + 20 + 4 * (n + i));
				k = { c: "vkCmdBindDescriptorSets", pipelineBindPoint: u(a), layout: u(a + 4), firstSet: u(a + 8), descriptorSets: sets, dynamicOffsets: dyn };
				break;
			}
			case 4: {
				need(8);
				const n = u(a + 4);
				need(8 + 12 * n);
				const buffers = new Array(n), offsets = new Array(n);
				for (let i = 0; i < n; i++) {
					buffers[i] = u(a + 8 + 4 * i);
					offsets[i] = q(a + 8 + 4 * n + 8 * i);
				}
				k = { c: "vkCmdBindVertexBuffers", firstBinding: u(a), buffers, offsets };
				break;
			}
			case 5:
				need(16);
				k = { c: "vkCmdBindIndexBuffer", buffer: u(a), offset: q(a + 8), indexType: u(a + 4) };
				break;
			case 6: {
				need(8);
				const n = u(a + 4);
				need(8 + 24 * n);
				const viewports = new Array(n);
				for (let i = 0; i < n; i++) {
					const b = a + 8 + 24 * i, g = (j) => dv.getFloat32(b + 4 * j, true);
					viewports[i] = { x: g(0), y: g(1), width: g(2), height: g(3), minDepth: g(4), maxDepth: g(5) };
				}
				k = { c: "vkCmdSetViewport", firstViewport: u(a), viewports };
				break;
			}
			case 7: {
				need(8);
				const n = u(a + 4);
				need(8 + 16 * n);
				const scissors = new Array(n);
				for (let i = 0; i < n; i++) {
					const b = a + 8 + 16 * i;
					scissors[i] = { offset: { x: dv.getInt32(b, true), y: dv.getInt32(b + 4, true) }, extent: { width: u(b + 8), height: u(b + 12) } };
				}
				k = { c: "vkCmdSetScissor", firstScissor: u(a), scissors };
				break;
			}
			case 8:
				need(16);
				k = { c: "vkCmdDraw", vertexCount: u(a), instanceCount: u(a + 4), firstVertex: u(a + 8), firstInstance: u(a + 12) };
				break;
			case 9:
				need(20);
				k = { c: "vkCmdDrawIndexed", indexCount: u(a), instanceCount: u(a + 4), firstIndex: u(a + 8), vertexOffset: dv.getInt32(a + 12, true), firstInstance: u(a + 16) };
				break;
			case 10: {
				need(16);
				const size = u(a + 12);
				need(16 + size);
				k = { c: "vkCmdPushConstants", layout: u(a), stageFlags: u(a + 4), offset: u(a + 8), values: bin.slice(a + 16, a + 16 + size) };
				break;
			}
			default: throw new VkDeviceLost(\`cmdsBin: unknown record \${op}\`);
		}
		out.push(k);
		p = a + (len + 3 & -4);
	}
	c.stats.parseMs += performance.now() - t0;
	return out;
}
function runSubmit(c, cmds) {`);
// Item CTS-CRASH (group A, 40+ of the CTS's 64 device losts): copies between a buffer and a depth/stencil image. The
// renderer took the whole format's bytes per texel (D24S8 = 4, D32S8 = 5) for a copy of one aspect, and split copies whose
// rows are not 256-byte multiples into one copy per row, which WebGPU refuses for depth/stencil (a copy must cover the whole
// subresource): the validation error lost the device and ended the program. Now: the aspect's own bytes per texel (stencil 1,
// depth16 2, depth32 4), rows staged through a 256-byte-aligned buffer, and a copy WebGPU cannot do (D24 depth, depth upload
// other than depth16, part of a subresource) is skipped with one log line: that copy's data is wrong (a CTS Fail), the
// program goes on.
once('\t\tconst base = r.bufferOffset || 0;\n\t\tconst copy = (offset, bpr, rows', '\t\tconst base = r.bufferOffset || 0;\n\t\tif (hasDepth(img.format) || hasStencil(img.format)) return this.copyDepthStencil(toImage, b, img, sub, aspect, off, w, h, d, z0, rowLen, imgH, base);\n\t\tconst copy = (offset, bpr, rows');
once('\tcopyImg(s, d, r) {', `\tcopyDepthStencil(toImage, b, img, sub, aspect, off, w, h, d, z0, rowLen, imgH, base) {
		const f = img.format, depthPart = aspect === "depth-only" || aspect === "all" && !hasStencil(f);
		const skip = (why) => {
			const seen = this.c.dsSkips ??= new Set(), key = f + ":" + why;
			if (!seen.has(key)) {
				seen.add(key);
				this.c.log(\`kwvk: \${toImage ? "vkCmdCopyBufferToImage" : "vkCmdCopyImageToBuffer"} on \${f}: \${why}; the copy is skipped\`);
			}
		};
		if (aspect === "all" && hasDepth(f) && hasStencil(f)) return skip("both aspects at once");
		if (depthPart && f.startsWith("depth24plus")) return skip("WebGPU cannot copy the depth of a 24-bit depth format");
		if (depthPart && toImage && f !== "depth16unorm") return skip("WebGPU writes depth from a buffer only into depth16unorm");
		const [lw, lh] = levelBlocks(img, sub.mipLevel || 0);
		if ((off.x || 0) || (off.y || 0) || w !== lw || h !== lh) return skip(\`a part (\${w}x\${h} at \${off.x || 0},\${off.y || 0}) of a \${lw}x\${lh} level: WebGPU copies whole depth/stencil levels only\`);
		const bpt = depthPart ? f === "depth16unorm" ? 2 : 4 : 1;
		const src = rowLen * bpt, row = w * bpt;
		const tex = { texture: img.tex, mipLevel: sub.mipLevel || 0, origin: [0, 0, z0], aspect };
		if (src % 256 === 0) {
			const layout = { buffer: b.buf, offset: base, bytesPerRow: src, rowsPerImage: imgH };
			if (toImage) this.enc.copyBufferToTexture(layout, tex, [w, h, d]);
			else this.enc.copyTextureToBuffer(tex, layout, [w, h, d]);
			return;
		}
		const pad = alignUp(row, 256);
		const st = this.dev.createBuffer({ size: Math.max(256, pad * h * d), usage: BU.COPY_SRC | BU.COPY_DST | BU.STORAGE, label: "kwvk depth/stencil staging" });
		this.scratch.push(st);
		const move = (from, fo, to, tO) => {
			if (row % 4 === 0 && fo % 4 === 0 && tO % 4 === 0) this.enc.copyBufferToBuffer(from, fo, to, tO, row);
			else this.byteCopy(from, fo, to, tO, row);
		};
		if (toImage) {
			for (let k = 0; k < d; k++) for (let y = 0; y < h; y++) move(b.buf, base + (k * imgH + y) * src, st, (k * h + y) * pad);
			this.enc.copyBufferToTexture({ buffer: st, offset: 0, bytesPerRow: pad, rowsPerImage: h }, tex, [w, h, d]);
		} else {
			this.enc.copyTextureToBuffer(tex, { buffer: st, offset: 0, bytesPerRow: pad, rowsPerImage: h }, [w, h, d]);
			for (let k = 0; k < d; k++) for (let y = 0; y < h; y++) move(st, (k * h + y) * pad, b.buf, base + (k * imgH + y) * src);
		}
	}
	copyImg(s, d, r) {`);
// Item CTS-CRASH, groups B-F: the CTS's other device losts. WebGPU refuses each of these at the submit, and a refused
// submit loses the device for the program. Each part below says the limit and what is done instead.
// B. 1D images. WebGPU's 1D textures have no mip levels, no layers and cannot be rendered to, so a 1D image is a 2D
// texture of height 1, and shaders are rewritten to match: spirv1dTo2d changes every 1D image type to 2D and gives each
// access a second coordinate (0.5 when sampled, texel row 0 otherwise). Self-contained: its source is copied into core.mjs.
export function spirv1dTo2d(code) {
	if (code.length < 20 || code.length & 3) return code;
	const w = new Uint32Array(code.buffer.slice(code.byteOffset, code.byteOffset + code.length));
	if (w[0] !== 119734787) return code;
	let has = false;
	for (let i = 5; i < w.length && (w[i] & 65535) !== 54; i += w[i] >>> 16 || 1) if ((w[i] & 65535) === 25 && w[i + 3] === 0) has = true;
	if (!has) return code;
	let bound = w[3];
	const types = new Map(), vt = new Map(), oneD = new Map(), consts = new Map(), vecs = new Map();
	const out = Array.from(w.subarray(0, 5)), decls = [];
	let at = -1;
	const put = (to, op, ...a) => {
		to.push(a.length + 1 << 16 | op, ...a);
	};
	const vec = (comp, n) => {
		const key = comp + ":" + n;
		let id = vecs.get(key);
		if (!id) {
			vecs.set(key, id = bound++);
			put(decls, 23, id, comp, n);
			types.set(id, [23, id, comp, n]);
		}
		return id;
	};
	const row = (comp, sampled) => { // the second coordinate: 0.5 (the middle of the only row) or 0
		const key = comp + ":" + sampled;
		let id = consts.get(key);
		if (!id) {
			const t = types.get(comp);
			consts.set(key, id = bound++);
			put(decls, 43, comp, id, t[0] === 22 && sampled ? t[2] === 16 ? 14336 : 1056964608 : 0);
		}
		return id;
	};
	const compOf = (id) => {
		const t = types.get(vt.get(id));
		return t[0] === 23 ? t[2] : t[1];
	};
	const part = (id, i) => {
		const t = types.get(vt.get(id));
		if (t[0] !== 23) return id;
		const r = bound++;
		put(out, 81, t[2], r, id, i);
		return r;
	};
	const make = (comp, parts) => {
		const r = bound++;
		put(out, 80, vec(comp, parts.length), r, ...parts);
		return r;
	};
	const coord = (id, layered, proj, sampled) => {
		const comp = compOf(id), parts = [part(id, 0)];
		if (proj) {
			const q = part(id, 1), y = bound++;
			put(out, 133, comp, y, q, row(comp, true));
			parts.push(y, q);
		} else {
			parts.push(row(comp, sampled));
			if (layered) parts.push(part(id, 1));
		}
		return make(comp, parts);
	};
	const operands = (k, m) => { // gradients and offsets of the image operands at k[m] get a zero second part
		if (k.length <= m) return;
		const mask = k[m];
		let p = m + 1;
		if (mask & 1) p++;
		if (mask & 2) p++;
		if (mask & 4) for (let i = 0; i < 2; i++, p++) k[p] = make(compOf(k[p]), [k[p], row(compOf(k[p]), false)]);
		if (mask & 8) {
			const comp = compOf(k[p]), id = bound++;
			put(decls, 44, vec(comp, 2), id, k[p], row(comp, false));
			k[p++] = id;
		}
		if (mask & 16) k[p] = make(compOf(k[p]), [k[p], row(compOf(k[p]), false)]);
	};
	const layered = (id) => { // undefined: not a 1D image
		let t = types.get(vt.get(id));
		if (t && t[0] === 32) t = types.get(t[3]);
		if (t && t[0] === 27) t = types.get(t[2]);
		return t && oneD.get(t[1]);
	};
	for (let i = 5; i < w.length;) {
		const n = w[i] >>> 16 || 1, op = w[i] & 65535, k = Array.from(w.subarray(i, i + n));
		i += n;
		if (op === 54 && at < 0) at = out.length;
		if (op >= 19 && op <= 33) {
			types.set(k[1], [op, ...k.slice(1)]);
			if (op === 23) vecs.set(k[2] + ":" + k[3], k[1]);
			if (op === 25 && k[3] === 0) {
				k[3] = 1;
				oneD.set(k[1], k[5] !== 0);
			}
		} else if (n > 2 && types.has(k[1])) vt.set(k[2], k[1]);
		let l;
		if (op >= 87 && op <= 94 && (l = layered(k[3])) !== void 0) {
			k[4] = coord(k[4], l, op >= 91, true);
			operands(k, op === 89 || op === 90 || op === 93 || op === 94 ? 6 : 5);
		} else if ((op === 95 || op === 98) && (l = layered(k[3])) !== void 0) {
			k[4] = coord(k[4], l, false, false);
			operands(k, 5);
		} else if (op === 99 && (l = layered(k[1])) !== void 0) {
			k[2] = coord(k[2], l, false, false);
			operands(k, 4);
		} else if (op === 60 && (l = layered(k[3])) !== void 0) k[4] = coord(k[4], l, false, false);
		else if (op === 105 && layered(k[3]) !== void 0) k[4] = coord(k[4], false, false, true);
		else if ((op === 103 || op === 104) && (l = layered(k[3])) !== void 0) {
			const t = types.get(k[1]), comp = t[0] === 23 ? t[2] : t[1], big = bound++;
			put(out, op, vec(comp, l ? 3 : 2), big, ...k.slice(3));
			if (l) put(out, 79, k[1], k[2], big, big, 0, 2);
			else put(out, 81, k[1], k[2], big, 0);
			continue;
		}
		for (const x of k) out.push(x);
	}
	out.splice(at < 0 ? out.length : at, 0, ...decls);
	out[3] = bound;
	return new Uint8Array(Uint32Array.from(out).buffer);
}
once('\t\tcode = code.slice();\n\t\tc.put(msg.id, {\n\t\t\tt: "shader",', '\t\tcode = spirv1dTo2d(code.slice());\n\t\tc.put(msg.id, {\n\t\t\tt: "shader",');
once('function makeTexture(c, msg, info) {', `${spirv1dTo2d}\nfunction makeTexture(c, msg, info) {\n\tif (msg.imageType === 2 && (hasDepth(info.tex) || hasStencil(info.tex))) throw new Error("WebGPU has no 3D depth/stencil textures");`);
once('const dim = msg.imageType === 0 ? "1d" : msg.imageType === 2 ? "3d" : "2d";', 'const dim = msg.imageType === 2 ? "3d" : "2d";');
once('\t\t\tdim === "1d" ? 1 : ext.height,', '\t\t\text.height,');
once('const VIEW_DIM = [\n\t"1d",', 'const VIEW_DIM = [\n\t"2d",');
once('\t\t\tif (v.viewType === 4) this.log("kwvk: vkCreateImageView: 1D array views are unsupported");\n', '');

// C. Multisampled images with layers. A multisampled WebGPU texture has one layer: the image is one texture per layer
// (img.msTex), and attachments, clears and resolves take the layer's. Sampling the whole array stays unsupported (WGSL has
// no multisampled array type).
// F (3D). A slice of a 3D image as an attachment is a 3D view plus depthSlice; the texture needs the render usage.
once('dim === "3d" ? ext.depth : msg.arrayLayers || 1', 'dim === "3d" ? ext.depth : samples > 1 ? 1 : msg.arrayLayers || 1');
once('(info.caps & 20) !== 0 && dim === "2d";', '(info.caps & 20) !== 0 && (dim === "2d" || (msg.usage & 16) !== 0 && !hasDepth(tex) && !hasStencil(tex));');
once('\t\tconst tex = makeTexture(c, msg, info);\n\t\tc.put(msg.id, {\n\t\t\tt: "image",\n\t\t\ttex,', '\t\tconst tex = makeTexture(c, msg, info);\n\t\tconst msTex = msg.samples > 1 && msg.arrayLayers > 1 ? [tex] : void 0;\n\t\tif (msTex) while (msTex.length < msg.arrayLayers) msTex.push(makeTexture(c, msg, info));\n\t\tc.put(msg.id, {\n\t\t\tt: "image",\n\t\t\ttex,\n\t\t\tmsTex,');
once('\t\tif (gpu) this.r.gpuDestroy(gpu);', '\t\tif (gpu) this.r.gpuDestroy(gpu);\n\t\tif (o.msTex) for (const t of o.msTex.slice(1)) this.r.gpuDestroy(t);');
once('\t\t\tdesc.arrayLayerCount = 1;\n\t\t\tdesc.aspect = "all";\n\t\t} else {', '\t\t\tdesc.arrayLayerCount = 1;\n\t\t\tdesc.aspect = "all";\n\t\t\tif (img.is3D) {\n\t\t\t\tdesc.dimension = "3d";\n\t\t\t\tdesc.baseArrayLayer = 0;\n\t\t\t}\n\t\t} else {');
// F (depth/stencil views). The view of one aspect must have that aspect's own format.
once('\t\t\t\telse desc.aspect = ds ? "depth-only" : "all";\n', '\t\t\t\telse desc.aspect = ds ? "depth-only" : "all";\n\t\t\t\tif (desc.aspect === "stencil-only") desc.format = "stencil8";\n\t\t\t\telse if (desc.aspect === "depth-only") desc.format = v.tex.replace("-stencil8", "");\n');
once('\t\tgv = img.tex.createView(desc);\n', '\t\tif (img.msTex) desc.baseArrayLayer = 0;\n\t\tgv = (img.msTex ? img.msTex[r.baseArrayLayer] : img.tex).createView(desc);\n');
once('\trenderableView(img, mip, layer) {\n\t\treturn img.tex.createView({', `	renderableView(img, mip, layer) {
		if (img.is3D) throw new Error("a slice of a 3D image is unsupported here");
		if (img.msTex) return img.msTex[layer].createView();
		return img.tex.createView({`);
once('\t\t\tfor (let m = 0; m < levels; m++) for (let l = 0; l < layers; l++) {\n\t\t\t\tconst view = this.renderableView(img, (r.baseMipLevel || 0) + m, (r.baseArrayLayer || 0) + l);', `			let flat;
			for (let m = 0; m < levels; m++) for (let l = 0; l < (img.is3D ? Math.max(1, img.depth >> (r.baseMipLevel || 0) + m) : layers); l++) {
				if (img.is3D && !(img.tex.usage & TU.RENDER_ATTACHMENT)) {
					const mip = (r.baseMipLevel || 0) + m, w = Math.max(1, img.width >> mip), h = Math.max(1, img.height >> mip);
					if (!l) {
						flat = this.tempTex(w, h, img.format, 1);
						this.enc.beginRenderPass({ colorAttachments: [{ view: flat.createView(), loadOp: "clear", storeOp: "store", clearValue: clearColorOf(color, img.format) }] }).end();
					}
					this.enc.copyTextureToTexture({ texture: flat }, { texture: img.tex, mipLevel: mip, origin: [0, 0, l] }, [w, h, 1]);
					continue;
				}
				const view = img.is3D ? img.tex.createView({ dimension: "3d", baseMipLevel: (r.baseMipLevel || 0) + m, mipLevelCount: 1 }) : this.renderableView(img, (r.baseMipLevel || 0) + m, (r.baseArrayLayer || 0) + l);`);
once('\t\t\t\t} else desc.colorAttachments.push({\n\t\t\t\t\tview,', '\t\t\t\t} else desc.colorAttachments.push({\n\t\t\t\t\tview,\n\t\t\t\t\t...img.is3D ? { depthSlice: l } : {},');
// vkCmdResolveImage: every layer of the region, and a 3D destination through a temporary 2D texture
once('\t\tfor (const r of k.regions || []) {\n\t\t\tconst e = r.extent || {};\n\t\t\tconst ss = r.srcSubresource || {};\n\t\t\tconst ds = r.dstSubresource || {};\n\t\t\tconst sw = Math.max', '\t\tfor (const r of k.regions || []) for (let l = 0; l < Math.max(1, Math.min(r.srcSubresource?.layerCount || 1, src.layers)); l++) {\n\t\t\tconst e = r.extent || {};\n\t\t\tconst ss = r.srcSubresource || {};\n\t\t\tconst ds = r.dstSubresource || {};\n\t\t\tconst sw = Math.max');
once('\t\t\tconst whole = !so.x &&', `			if (!RESOLVABLE.test(src.format)) {
				if (dst.is3D || src.format !== dst.format || (so.x || 0) !== (dO.x || 0) || (so.y || 0) !== (dO.y || 0)) throw new Error(\`this resolve of \${src.format} is unsupported\`);
				this.msResolve(this.renderableView(src, ss.mipLevel || 0, (ss.baseArrayLayer || 0) + l), this.renderableView(dst, ds.mipLevel || 0, (ds.baseArrayLayer || 0) + l), void 0, src.format, src.samples, so.x || 0, so.y || 0, e.width, e.height);
				continue;
			}
			const whole = !so.x &&`);
once('const whole = !so.x &&', 'const whole = !dst.is3D && !so.x &&');
once('\t\t\tlet target = this.renderableView(dst, ds.mipLevel || 0, ds.baseArrayLayer || 0);', '\t\t\tlet target = whole ? this.renderableView(dst, ds.mipLevel || 0, (ds.baseArrayLayer || 0) + l) : void 0;');
once('\t\t\t\tview: this.renderableView(src, ss.mipLevel || 0, ss.baseArrayLayer || 0),\n\t\t\t\tresolveTarget', '\t\t\t\tview: this.renderableView(src, ss.mipLevel || 0, (ss.baseArrayLayer || 0) + l),\n\t\t\t\tresolveTarget');
once('\t\t\t\t\t\tdO.x || 0,\n\t\t\t\t\t\tdO.y || 0,\n\t\t\t\t\t\tds.baseArrayLayer || 0\n', '\t\t\t\t\t\tdO.x || 0,\n\t\t\t\t\t\tdO.y || 0,\n\t\t\t\t\t\tdst.is3D ? dO.z || 0 : (ds.baseArrayLayer || 0) + l\n');
// vkCmdCopyImage between multisampled images: drawn sample by sample (their textures have no copy usage)
once('\t\tif (s.format === d.format || srgbTwin(s.format) === d.format) {\n\t\t\tthis.enc.copyTextureToTexture', `		if (s.samples > 1 || d.samples > 1) {
			const [x, y] = src.origin;
			if (s.samples !== d.samples || s.format !== d.format || x !== dst.origin[0] || y !== dst.origin[1]) throw new Error("this copy between multisampled images is unsupported");
			for (let l = 0; l < n; l++) this.msCopy(this.renderableView(s, 0, src.origin[2] + l), this.renderableView(d, 0, dst.origin[2] + l), s.format, s.samples, x, y, e.width, e.height);
			return;
		}
		if (s.format === d.format || srgbTwin(s.format) === d.format) {
			this.enc.copyTextureToTexture`);

// D. Attachments of different sizes. Vulkan wants each at least as large as the framebuffer, WebGPU wants all equal. The
// ones that do not have the pass's size (the depth attachment's, or the smallest) are drawn as temporary textures: the
// framebuffer's part is copied in before the pass when it loads, and back after it. Also a resolve into a 3D slice.
// F (feedback). An input attachment that the same subpass also writes is read from a copy made before the pass.
once('\t\tconst view = (a) => this.c.viewFor(this.c.get(rp.fb.views[a], "imageView"), "att");', `		const plan = this.planAttachments(rp, sp);
		const view = (a) => plan?.get(a)?.view ?? this.c.viewFor(this.c.get(rp.fb.views[a], "imageView"), "att");
		const slice = (a) => {
			const v = this.c.get(rp.fb.views[a], "imageView");
			return v.image.is3D && !plan?.has(a) ? { depthSlice: v.range.baseArrayLayer } : void 0;
		};`);
once('\t\t\t\t\tview: view(a),\n\t\t\t\t\tloadOp: load(a, att.loadOp),', '\t\t\t\t\tview: view(a),\n\t\t\t\t\t...slice(a),\n\t\t\t\t\tloadOp: load(a, att.loadOp),');
once('\t\tconst colorFormats = colors.map((a) => a === 4294967295 ? null : atts[a].tex);', `		if (!atts.length) { // no attachment: the pass is as large as its render area
			width = (k.renderArea?.offset?.x || 0) + (k.renderArea?.extent?.width || 1);
			height = (k.renderArea?.offset?.y || 0) + (k.renderArea?.extent?.height || 1);
		}
		const colorFormats = colors.map((a) => a === 4294967295 ? null : atts[a].tex);`);
once('\t\tthis.prepareFans();\n\t\tthis.pass = this.enc.beginRenderPass(desc);', `		this.prepareFans();
		if (plan) sp.colors.forEach((a, j) => {
			const ca = desc.colorAttachments[j];
			if (ca && plan.has(a)) {
				if (ca.loadOp === "load") this.planCopy(plan.get(a), true);
				if (ca.storeOp === "store") this.passBacks.push(plan.get(a));
			}
			if (ca?.resolveTarget && plan.has(sp.resolves[j])) this.passBacks.push(plan.get(sp.resolves[j]));
		});
		sp.colors.forEach((a, j) => { // a format WebGPU does not resolve: drawn after the pass
			const ca = desc.colorAttachments[j];
			if (!ca?.resolveTarget || RESOLVABLE.test(pass.atts[a].tex)) return;
			delete ca.resolveTarget;
			ca.storeOp = "store";
			const t = plan?.get(sp.resolves[j]), at = t && this.passBacks.indexOf(t);
			this.passBacks.splice(t ? at : this.passBacks.length, 0, { draw: [ca.view, view(sp.resolves[j]), slice(sp.resolves[j]), pass.atts[a].tex, pass.atts[a].samples || 1, 0, 0, rp.width, rp.height] });
		});
		this.feedback(rp, sp);
		if (noAttachments(sp)) desc.colorAttachments[Math.min(7, sp.colors.length)] = {
			view: this.tempTex(rp.width, rp.height, "r8unorm", sp.samples).createView(),
			loadOp: "clear",
			storeOp: "discard"
		};
		this.pass = this.enc.beginRenderPass(desc);`);
once('\t\tif (this.pass) this.pass.end();\n\t\tthis.pass = null;\n', '\t\tif (this.pass) this.pass.end();\n\t\tthis.pass = null;\n\t\tthis.c.feedback = void 0;\n\t\tif (this.passBacks.length) for (const t of this.passBacks.splice(0)) t.draw ? this.msResolve(...t.draw) : this.planCopy(t, false);\n');
once('\tbeginSubpass() {\n', `	passBacks = [];
	tempTex(width, height, format, samples) {
		const t = this.dev.createTexture({
			size: [width, height, 1],
			format,
			sampleCount: samples,
			usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING | (samples > 1 ? 0 : TU.COPY_SRC | TU.COPY_DST),
			label: "kwvk temporary attachment"
		});
		this.scratch.push(t);
		return t;
	}
	planAttachments(rp, sp) {
		let S, mixed = false;
		const all = [];
		const add = (a, depth, resolve) => {
			if (a === void 0 || a === 4294967295) return;
			const v = this.c.get(rp.fb.views[a], "imageView"), mip = v.range.baseMipLevel;
			const w = Math.max(1, v.image.width >> mip), h = Math.max(1, v.image.height >> mip);
			if (S && (S.w !== w || S.h !== h) || resolve && v.image.is3D) mixed = true;
			if (!S || depth) S = { w, h, depth };
			else if (!S.depth) S = { w: Math.min(S.w, w), h: Math.min(S.h, h) };
			all.push({ a, v, mip, w, h, force: resolve && v.image.is3D });
		};
		add(sp.depth, true);
		for (const a of sp.colors) add(a);
		for (const a of sp.resolves) add(a, false, true);
		if (!mixed) return;
		rp.width = Math.min(rp.width, S.w);
		rp.height = Math.min(rp.height, S.h);
		const plan = /* @__PURE__ */ new Map();
		for (const t of all) {
			if (t.w === S.w && t.h === S.h && !t.force || plan.has(t.a)) continue;
			t.tex = this.tempTex(S.w, S.h, t.v.tex, t.v.image.samples);
			t.view = t.tex.createView();
			t.cw = Math.min(rp.width, t.w);
			t.ch = Math.min(rp.height, t.h);
			plan.set(t.a, t);
		}
		return plan;
	}
	planCopy(t, inward) {
		const img = t.v.image;
		if (img.samples > 1) {
			const own = this.c.viewFor(t.v, "att");
			this.msCopy(inward ? own : t.view, inward ? t.view : own, t.v.tex, img.samples, 0, 0, t.cw, t.ch);
			return;
		}
		const own = { texture: img.tex, mipLevel: t.mip, origin: [0, 0, t.v.range.baseArrayLayer] }, tmp = { texture: t.tex };
		this.enc.copyTextureToTexture(inward ? own : tmp, inward ? tmp : own, [t.cw, t.ch, 1]);
	}
	msCopy(from, to, format, samples, x, y, w, h) {
		this.msDraw(msCopyPipeline(this.c, format, samples, false), from, { view: to }, x, y, w, h);
	}
	msResolve(from, to, slice, format, samples, x, y, w, h) {
		this.msDraw(msCopyPipeline(this.c, format, samples, true), from, { view: to, ...slice }, x, y, w, h);
	}
	msDraw(p, from, to, x, y, w, h) {
		const pass = this.enc.beginRenderPass({ colorAttachments: [{ ...to, loadOp: "load", storeOp: "store" }], label: "kwvk multisampled copy" });
		pass.setPipeline(p.pipeline);
		pass.setBindGroup(0, this.dev.createBindGroup({ layout: p.bgl, entries: [{ binding: 0, resource: from }] }));
		pass.setScissorRect(x, y, w, h);
		pass.draw(3);
		pass.end();
	}
	feedback(rp, sp) {
		for (const a of sp.inputs || []) {
			if (a === 4294967295 || !(sp.colors.includes(a) || sp.resolves.includes(a) || sp.depth === a)) continue;
			const v = this.c.get(rp.fb.views[a], "imageView"), img = v.image, mip = v.range.baseMipLevel;
			const w = Math.max(1, img.width >> mip), h = Math.max(1, img.height >> mip);
			if (img.is3D || img.samples > 1 && (hasDepth(img.format) || hasStencil(img.format))) continue;
			const tex = this.tempTex(w, h, img.format, img.samples);
			if (img.samples > 1) this.msCopy(this.c.viewFor(v, "att"), tex.createView(), img.format, img.samples, 0, 0, w, h);
			else this.enc.copyTextureToTexture({ texture: img.tex, mipLevel: mip, origin: [0, 0, v.range.baseArrayLayer] }, { texture: tex }, [w, h, 1]);
			(this.c.feedback ||= /* @__PURE__ */ new Map()).set(img, tex);
		}
	}
	beginSubpass() {
		// left over when an earlier begin was refused half way: they belong to that pass, not to this one
		this.passBacks.length = 0;
		this.c.feedback = void 0;
`);
once('function clearPipeline(c, sp, target, aspect) {', `const RESOLVABLE = /^(r8|rg8|rgba8|bgra8)unorm(-srgb)?$|^(r|rg|rgba)16float$|^rgb10a2unorm$|^rg11b10ufloat$/;
// copies a multisampled texture sample by sample, or (resolve) into one sample: the mean, sample 0 of an integer format
function msCopyPipeline(c, format, samples, resolve) {
	const key = format + ":" + samples + ":" + resolve;
	let p = (c.msCopies ||= /* @__PURE__ */ new Map()).get(key);
	if (p) return p;
	const kind = texFormatInfo(format)?.kind;
	if (hasDepth(format) || hasStencil(format)) throw new Error(\`a multisampled copy of \${format} is unsupported\`);
	const T = kind === "uint" ? "u32" : kind === "sint" ? "i32" : "f32";
	const module = c.dev.createShaderModule({ code: \`@group(0) @binding(0) var t: texture_multisampled_2d<\${T}>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4. - 1., f32(i >> 1u) * 4. - 1., 0., 1.); }
\${!resolve ? \`@fragment fn fs(@builtin(position) p: vec4f, @builtin(sample_index) s: u32) -> @location(0) vec4<\${T}> { return textureLoad(t, vec2i(p.xy), s); }\` : T === "f32" ? \`@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
	var sum = vec4f();
	for (var i = 0; i < \${samples}; i++) { sum += textureLoad(t, vec2i(p.xy), i); }
	return sum / \${samples}.;
}\` : \`@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4<\${T}> { return textureLoad(t, vec2i(p.xy), 0); }\`}\` });
	const bgl = c.dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.FRAGMENT, texture: { sampleType: kind === "uint" || kind === "sint" ? kind : "unfilterable-float", multisampled: true } }] });
	p = { bgl, pipeline: c.dev.createRenderPipeline({
		label: "kwvk multisampled copy",
		layout: c.dev.createPipelineLayout({ bindGroupLayouts: [bgl] }),
		vertex: { module, entryPoint: "vs" },
		fragment: { module, entryPoint: "fs", targets: [{ format }] },
		multisample: { count: resolve ? 1 : samples }
	}) };
	c.msCopies.set(key, p);
	return p;
}
function noAttachments(sp) {
	return !sp.depthFormat && !sp.colorFormats.some(Boolean);
}
function clearPipeline(c, sp, target, aspect) {`);
once('\t\tlet bg = override ? void 0 : set.cache.get(slot.key);', '\t\tconst loop = this.feedback && slot.entries.some((e) => e.texture) ? this.feedback : void 0;\n\t\tlet bg = override || loop ? void 0 : set.cache.get(slot.key);');
once('\t\t\t} else if (e.texture) {\n\t\t\t\tconst v = this.get(d.imageView, "imageView");\n', `			} else if (e.texture) {
				let v = this.get(d.imageView, "imageView");
				if (loop?.has(v.image)) v = {
					...v,
					image: { ...v.image, tex: loop.get(v.image), msTex: void 0, mipLevels: 1, layers: 1 },
					range: { ...v.range, baseMipLevel: 0, levelCount: 1, baseArrayLayer: 0, layerCount: 1 },
					cache: /* @__PURE__ */ new Map()
				};
`);
once('\t\tif (!override) set.cache.set(slot.key, bg);', '\t\tif (!override && !loop) set.cache.set(slot.key, bg);');

// E. Pipelines without a fragment shader (or whose shader leaves out a color output) in a pass with color attachments:
// WebGPU wants the pass's color targets in the pipeline, so they are listed with write mask 0 and an empty shader stands in.
// Rasterizer discard = the same plus a depth test that never passes. A pass with no attachment at all gets a small one
// nobody writes. Alpha to coverage without a color target 0 is dropped with a log line.
once('\t} else if (rs.rasterizerDiscardEnable) c.log("kwvk: vkCreateGraphicsPipelines: rasterizer discard is unsupported (fragments dropped)");', `	} else if (sp.colorFormats.some(Boolean) || noAttachments(sp)) desc.fragment = {
		module: c.emptyFs ||= c.dev.createShaderModule({ code: "@fragment fn main() {}", label: "kwvk empty fragment shader" }),
		entryPoint: "main",
		targets: sp.colorFormats.map((f) => f ? { format: f, writeMask: 0 } : null)
	};
	if (desc.fragment) {
		const t = desc.fragment.targets;
		if (noAttachments(sp)) t[Math.min(7, t.length)] = { format: "r8unorm", writeMask: 0 };
		if (fs && desc.fragment.module === fs.module) {
			const outs = fs.res.outLocations ||= fragmentOutputs(fs.res.wgsl);
			t.forEach((x, i) => {
				if (x && !outs.has(i)) {
					x.writeMask = 0;
					delete x.blend;
				}
			});
		}
	}
	if (desc.multisample.alphaToCoverageEnabled && !(desc.fragment?.targets[0]?.writeMask !== void 0 && sp.colorFormats[0] && fs && desc.fragment.module === fs.module && fs.res.outLocations.has(0))) {
		c.log("kwvk: vkCreateGraphicsPipelines: alpha to coverage without a written color attachment 0 is unsupported (off)");
		delete desc.multisample.alphaToCoverageEnabled;
	}`);
once('\t\tdesc.depthStencil = ds;\n\t}\n\tv = c.dev.createRenderPipeline(desc);', `		if (rs.rasterizerDiscardEnable) {
			ds.depthWriteEnabled = false;
			ds.depthCompare = depth ? "never" : "always";
			ds.stencilWriteMask = 0;
		}
		desc.depthStencil = ds;
	}
	v = c.dev.createRenderPipeline(desc);`);
once('function pipelineVariant(c, p, sp, dyn, stripFormat, refined) {', `function fragmentOutputs(wgsl) {
	const m = /@fragment[^]*?\\)\\s*->\\s*([^{]*)\\{/.exec(wgsl);
	if (!m) return /* @__PURE__ */ new Set();
	const ret = m[1].trim();
	const body = /^\\w+$/.test(ret) ? new RegExp(\`struct\\\\s+\${ret}\\\\s*\\\\{([^}]*)\\\\}\`).exec(wgsl)?.[1] || "" : ret;
	return new Set([...body.matchAll(/@location\\((\\d+)\\)/g)].map((x) => Number(x[1])));
}
function pipelineVariant(c, p, sp, dyn, stripFormat, refined) {`);

// F (singles). A vertex binding no attribute reads need not be bound; a whole-buffer vkCmdFillBuffer and the depth/stencil
// staging took upload space nobody had counted ("upload buffer overflow").
once('\tconst buffers = (vi.vertexBindingDescriptions || []).slice()', '\tconst buffers = (vi.vertexBindingDescriptions || []).filter((b) => (vi.vertexAttributeDescriptions || []).some((a) => a.binding === b.binding))');
once('\t\t\t\t\tconst src = this.up.alloc(new Uint8Array(words.buffer), 4);\n\t\t\t\t\tthis.enc.copyBufferToBuffer(this.up.buf, src, b.buf, off, size);', `					if (isWhole(k.size) && size) {
						const t = this.dev.createBuffer({ size, usage: BU.COPY_SRC, mappedAtCreation: true, label: "kwvk fill" });
						new Uint32Array(t.getMappedRange()).set(words);
						t.unmap();
						this.scratch.push(t);
						this.enc.copyBufferToBuffer(t, 0, b.buf, off, size);
						break;
					}
					const src = this.up.alloc(new Uint8Array(words.buffer), 4);
					this.enc.copyBufferToBuffer(this.up.buf, src, b.buf, off, size);`);
once('\t\t\telse this.byteCopy(from, fo, to, tO, row);', '\t\t\telse this.byteCopy(from, fo, to, tO, row, false);');

// A command the renderer itself refuses (an exception while it is encoded: an unsupported copy, an image or a pipeline
// that failed at its creation) no longer loses the device: it is skipped with one log line per kind, as the depth/stencil
// copies above. Its result is wrong (a CTS Fail) and the program goes on. A malformed command still loses the device.
once('\t\t\tthrow abandon(`command ${i} (${typeof k?.c === "string" ? k.c.slice(0, 64) : "?"})`, e);', `			if (typeof k?.c !== "string" || e instanceof VkDeviceLost) throw abandon(\`command \${i} (\${typeof k?.c === "string" ? k.c.slice(0, 64) : "?"})\`, e);
			if (k.c === "vkCmdBindPipeline") (k.pipelineBindPoint === 1 ? ex.comp : ex.gfx).pipeline = void 0;
			if (k.c === "vkCmdBeginQuery") try { // its result reads as 0 instead of never coming
				const { p, q } = ex.queryPool(k);
				ex.touchAvail(p, q);
			} catch {}
			const why = \`\${k.c.slice(0, 64)}: \${e?.message ?? e}\`, key = why.replace(/\\d+/g, "#"), seen = c.cmdSkips ??= new Set();
			c.stats.errors++;
			if (!seen.has(key) && seen.size < 200) {
				seen.add(key);
				c.log(\`kwvk: vkQueueSubmit: command \${i} (\${why}); the command is skipped\`);
			}`);
// Item VK-LOST-HANG: a guest program must never wait for ever for the renderer. After a lost device (the GPU process ended)
// the browser can leave requestAdapter() or requestDevice() without an answer: every new Vulkan program then waited in
// vkCreateInstance for good. Now each request has VK_ASK_MS; then the program gets an error (VK_ERROR_INCOMPATIBLE_DRIVER)
// and goes on. A renderer that could not be made is tried again by the next program; before, one failure lasted until the
// page was loaded again. The answer that comes late is dropped, its device destroyed.
once('async function probeCanvas(gpu) {', `const VK_ASK_MS = 1e4;
function askGpu(what, ask) {
	let timer, late = false;
	const p = Promise.resolve(ask());
	p.then((v) => {
		if (late) v?.destroy?.();
	}, () => {});
	return Promise.race([p, new Promise((_, no) => {
		timer = setTimeout(() => {
			late = true;
			no(/* @__PURE__ */ new Error(\`the browser did not answer \${what} in \${VK_ASK_MS / 1e3} s\`));
		}, VK_ASK_MS);
	})]).finally(() => clearTimeout(timer));
}
async function probeCanvas(gpu) {`);
once('\t\tconst adapter = await gpu.requestAdapter();\n\t\tif (!adapter) return "no adapter for the probe";\n\t\tdev = await adapter.requestDevice();',
  '\t\tconst adapter = await askGpu("requestAdapter()", () => gpu.requestAdapter());\n' +
    '\t\tif (!adapter) return "no adapter for the probe";\n\t\tdev = await askGpu("requestDevice()", () => adapter.requestDevice());');
once('adapter = await gpu.requestAdapter(opts.powerPreference ? { powerPreference: opts.powerPreference } : void 0) ?? void 0;',
  'adapter = await askGpu("requestAdapter()", () => gpu.requestAdapter(opts.powerPreference ? { powerPreference: opts.powerPreference } : void 0)) ?? void 0;');
once('\t\t\t\tdevice = await adapter.requestDevice({\n\t\t\t\t\trequiredFeatures: [...adapter.features],\n\t\t\t\t\trequiredLimits\n\t\t\t\t});',
  '\t\t\t\tdevice = await askGpu("requestDevice()", () => adapter.requestDevice({\n' +
    '\t\t\t\t\trequiredFeatures: [...adapter.features],\n\t\t\t\t\trequiredLimits\n\t\t\t\t}));');
once('\t\t\tthis.#log(`[host] vk: no renderer: ${msg}`);\n',
  '\t\t\tthis.#log(`[host] vk: no renderer: ${msg}`);\n\t\t\tif (!this.#prep.opts.device) this.#renderer = void 0;\n');
// VK-FIXES: VK_EXT_robustness2 nullDescriptor (the guest ICD's vk-nulldesc.patch). A null buffer or image view comes as
// id 0: the descriptor is dropped, as a null texel buffer view already was, so binding takes the renderer's own "not
// written" placeholder (a zeroed buffer, a 1x1 texture): reads give zeros. A sampler-only write has no view and is kept.
once('\t\t\t\tconst k = dkey(b, el);\n\t\t\t\tconst prev = set.desc.get(k);',
  '\t\t\t\tif (w.imageInfo?.length ? w.descriptorType !== DT.SAMPLER && !d.imageView : w.bufferInfo?.length && !d.buffer) {\n' +
  '\t\t\t\t\tset.desc.delete(dkey(b, el));\n\t\t\t\t\tel++;\n\t\t\t\t\tcontinue;\n\t\t\t\t}\n' +
  '\t\t\t\tconst k = dkey(b, el);\n\t\t\t\tconst prev = set.desc.get(k);');
// VK-FIXES: a shader may declare a binding as an array of one element (ubo[1], sampler[1]); the shader translator maps an
// array only through opts.arrays, which the layout built for more than one element alone. Shaders without arrays ignore
// the entry (the bind group follows the reflection), so one-element bindings get an entry too.
once('\t\t\tif (d.count > 1) {\n\t\t\t\tarrays[b] = {', '\t\t\tif (d.count >= 1) {\n\t\t\t\tarrays[b] = {');
// VK-FIXES: a computed index into a one-element descriptor array: the shader translator turns it into a switch that needs
// each loaded handle used once, and fails. The only valid index into one element is 0, so the module gets the constant 0
// there before translation (a new OpConstant 0 after the first 32-bit OpTypeInt when the module has none). Unit checks:
// tests/zink-one-index.mjs.
function oneElementIndex(code) {
	if (code.length < 20 || code.length & 3) return code;
	const w = new Uint32Array(code.buffer.slice(code.byteOffset, code.byteOffset + code.length));
	if (w[0] !== 119734787) return code;
	const int32 = new Set(), consts = new Map(), one = new Set(), ptrs = new Set(), vars = new Set(), chains = [];
	let zero = 0, intAt = -1, intType = 0;
	for (let i = 5; i < w.length; i += w[i] >>> 16 || 1) {
		const op = w[i] & 65535;
		if (op === 21 && w[i + 2] === 32) {
			int32.add(w[i + 1]);
			if (intAt < 0) (intAt = i + (w[i] >>> 16)), (intType = w[i + 1]);
		} else if (op === 43) {
			consts.set(w[i + 2], w[i + 3]);
			if (int32.has(w[i + 1]) && w[i + 3] === 0) zero ||= w[i + 2];
		} else if (op === 28 && consts.get(w[i + 3]) === 1) one.add(w[i + 1]);
		else if (op === 32 && one.has(w[i + 3])) ptrs.add(w[i + 1]);
		else if (op === 59 && ptrs.has(w[i + 1]) && [0, 2, 12].includes(w[i + 3])) vars.add(w[i + 2]); // UniformConstant, Uniform, StorageBuffer
		else if ((op === 65 || op === 66) && (w[i] >>> 16) > 4 && vars.has(w[i + 3]) && !consts.has(w[i + 4])) chains.push(i + 4);
	}
	if (!chains.length || (!zero && intAt < 0)) return code;
	let out = w;
	if (!zero) {
		zero = w[3];
		out = new Uint32Array(w.length + 4);
		out.set(w.subarray(0, intAt));
		out.set([4 << 16 | 43, intType, zero, 0], intAt);
		out.set(w.subarray(intAt), intAt + 4);
		out[3] = zero + 1;
	}
	for (const at of chains) out[at >= intAt && out !== w ? at + 4 : at] = zero;
	return new Uint8Array(out.buffer);
}
// GL-ZINK-PRESENT: Zink decorates its fragment outputs with an explicit Index 0, also at Location 1; the translator turns any
// Index into @blend_src, which WGSL allows only for dual-source blending at Location 0. Index 0 is the default, so it is
// dropped, except on a Location 0 output of a module that also has an Index 1 (real dual-source blending, left as it is).
function defaultIndexDrop(code) {
	if (code.length < 20 || code.length & 3) return code;
	const w = new Uint32Array(code.buffer.slice(code.byteOffset, code.byteOffset + code.length));
	if (w[0] !== 119734787) return code;
	const loc = new Map(), idx0 = [];
	let dual = false;
	for (let i = 5; i < w.length; i += w[i] >>> 16 || 1) {
		if ((w[i] & 65535) !== 71 || w[i] >>> 16 !== 4) continue;
		if (w[i + 2] === 30) loc.set(w[i + 1], w[i + 3]);
		else if (w[i + 2] === 32) w[i + 3] ? (dual = true) : idx0.push(i);
	}
	const drop = new Set(idx0.filter((i) => !(dual && loc.get(w[i + 1]) === 0)));
	if (!drop.size) return code;
	const out = [];
	for (let i = 0; i < w.length; ) {
		const n = i < 5 ? 1 : w[i] >>> 16 || 1;
		if (!drop.has(i)) for (let k = 0; k < n; k++) out.push(w[i + k]);
		i += n;
	}
	return new Uint8Array(Uint32Array.from(out).buffer);
}
// GL-ZINK-WEBKIT: Zink declares each uniform block as one array of 32-bit words with stride 4 (its scalar layout); in the
// uniform address space WGSL takes that stride only with the uniform_buffer_standard_layout language feature, which Safari's
// WebGPU lacks, so every Zink pipeline failed there. Such an array becomes an array of 4-word vectors with stride 16 (the same
// bytes) and each index i becomes [i >> 2][i & 3], in every browser. An array used anywhere but a Uniform Block, or reached
// in another way than access chains, is left as it is. Unit checks: tests/zink-one-index.mjs.
function uboScan(w) {
	const m = { w, at: new Map(), type: new Map(), cval: new Map(), ptr: new Map(), stride: new Map(), offs: new Map(), fn: -1 };
	m.block = new Set();
	m.ints = new Set();
	const NO_TYPE = new Set([8, 56, 62, 63, 99, 218, 219, 220, 221, 224, 225, 228, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255, 317, 4416, 5380]);
	for (let i = 5; i < w.length; i += w[i] >>> 16 || 1) {
		const op = w[i] & 65535, n = w[i] >>> 16;
		if (op === 54 && m.fn < 0) m.fn = i;
		if (m.fn >= 0) {
			if (!NO_TYPE.has(op) && n > 2) m.type.set(w[i + 2], w[i + 1]);
			continue;
		}
		if (op >= 19 && op <= 39 && op !== 33) m.at.set(w[i + 1], i);
		if (op === 21 && w[i + 2] === 32) m.ints.add(w[i + 1]);
		else if (op === 32) m.ptr.set(w[i + 1], [w[i + 2], w[i + 3]]);
		else if (op === 71 && w[i + 2] === 6) m.stride.set(w[i + 1], [w[i + 3], i + 3]);
		else if (op === 71 && w[i + 2] === 2) m.block.add(w[i + 1]);
		else if (op === 72 && w[i + 3] === 35) m.offs.set(`${w[i + 1]}.${w[i + 2]}`, w[i + 4]);
		else if (op === 43 && n === 4) m.cval.set(w[i + 2], w[i + 3]);
		if ((op >= 41 && op <= 52) || op === 59) m.type.set(w[i + 2], w[i + 1]);
	}
	m.kids = (t) => {
		const i = m.at.get(t), op = i === undefined ? 0 : w[i] & 65535;
		return op === 28 || op === 29 ? [w[i + 2]] : op === 30 ? [...w.subarray(i + 2, i + (w[i] >>> 16))] : [];
	};
	return m;
}
// the targets: a 32-bit scalar array with stride 4 whose every use is a member at a 16-byte offset of a Block struct (the last
// member when its length is not a multiple of 4), reached only through Uniform pointers; any other array is left as it is
function uboTargets(m) {
	const { w, at } = m, targets = new Map(), bad = new Set();
	const scalar32 = (t) => {
		const i = at.get(t);
		return i !== undefined && ((w[i] & 65535) === 21 || (w[i] & 65535) === 22) && w[i + 2] === 32;
	};
	for (const [a, j] of at) {
		if ((w[j] & 65535) !== 28 || !scalar32(w[j + 2]) || m.stride.get(a)?.[0] !== 4) continue;
		const len = m.cval.get(w[j + 3]), lenType = m.type.get(w[j + 3]);
		if (len && m.ints.has(lenType)) targets.set(a, { j, len, lenType, elem: w[j + 2] });
	}
	for (const [s, i] of at) {
		const op = w[i] & 65535;
		if (op !== 30) {
			if (op !== 28 && op !== 29) for (const k of m.kids(s)) bad.add(k);
			continue;
		}
		const mem = [...w.subarray(i + 2, i + (w[i] >>> 16))];
		mem.forEach((a, k) => {
			if (!targets.has(a)) return;
			if (!m.block.has(s) || (m.offs.get(`${s}.${k}`) ?? -1) % 16 || (targets.get(a).len % 4 && k !== mem.length - 1)) bad.add(a);
		});
	}
	const holds = (t, a, seen = new Set()) => t === a || (!seen.has(t) && (seen.add(t), m.kids(t).some((k) => holds(k, a, seen))));
	for (const [, [sc, t]] of m.ptr) if (sc !== 2) for (const a of targets.keys()) if (holds(t, a)) bad.add(a);
	for (const a of bad) targets.delete(a);
	return targets;
}
// the access chains that index a target (null when a value pointing into one is used in any other way)
function uboChains(m, targets) {
	const { w, type, ptr } = m;
	const holds = (t, seen = new Set()) => targets.has(t) || (!seen.has(t) && (seen.add(t), m.kids(t).some((k) => holds(k, seen))));
	const vals = new Set();
	for (const [v, t] of type) if (ptr.has(t) && holds(ptr.get(t)[1])) vals.add(v);
	const lits = { 61: 4, 62: 3, 81: 4, 79: 5, 251: 3, 8: 1, 246: 3, 247: 2, 43: 3 };
	for (let i = 5; i < w.length; i += w[i] >>> 16 || 1) {
		const op = w[i] & 65535, n = w[i] >>> 16;
		if (op === 15 || op === 5 || op === 6 || op === 71 || op === 72 || op === 332) continue;
		for (let k = 1; k < Math.min(n, lits[op] || n); k++) {
			if (!vals.has(w[i + k]) || ((op === 65 || op === 66) && k === 3) || ((op === 65 || op === 66 || op === 59) && k === 2)) continue;
			if (op !== 12 || k !== 4) return null;
		}
	}
	const edits = [];
	for (let i = m.fn; i < w.length; i += w[i] >>> 16 || 1) {
		const op = w[i] & 65535, n = w[i] >>> 16;
		if ((op !== 65 && op !== 66) || !vals.has(w[i + 3])) continue;
		let t = ptr.get(type.get(w[i + 3]))?.[1];
		for (let k = 4; k < n; k++) {
			if (targets.has(t)) {
				if (k !== n - 1) return null;
				edits.push({ i, k, idx: w[i + k], tg: targets.get(t) });
				break;
			}
			const j = m.at.get(t), top = j === undefined ? 0 : w[j] & 65535;
			if (top === 30) {
				const c = m.cval.get(w[i + k]);
				if (c === undefined) return null;
				t = w[j + 2 + c];
			} else if (top === 28 || top === 29 || top === 23) t = w[j + 2];
			else return null;
		}
	}
	return edits;
}
function uboVec4(code) {
	if (code.length < 20 || code.length & 3) return code;
	const w = new Uint32Array(code.buffer.slice(code.byteOffset, code.byteOffset + code.length));
	if (w[0] !== 119734787) return code;
	const m = uboScan(w);
	if (m.fn < 0) return code;
	const targets = uboTargets(m);
	const edits = targets.size ? uboChains(m, targets) : null;
	if (!edits) return code;
	// per target: a vec4 type, the new length and the index constants before the first target; a dynamic index gets 2-3 ops
	const first = Math.min(...[...targets.values()].map((tg) => tg.j));
	for (const tg of targets.values()) if (m.at.get(tg.lenType) > first || m.at.get(tg.elem) > first) return code;
	let bound = w[3];
	const before = new Map(), repl = new Map(), lit = new Map(), cache = new Map(), vec4 = new Map();
	const put = (pos, words) => before.set(pos, [...(before.get(pos) || []), ...words]);
	const cst = (t, v) => {
		if (!cache.has(`${t}.${v}`)) cache.set(`${t}.${v}`, bound), put(first, [4 << 16 | 43, t, bound++, v]);
		return cache.get(`${t}.${v}`);
	};
	for (const [a, tg] of targets) {
		let v = [...m.at].find(([, i]) => i < first && (w[i] & 65535) === 23 && w[i + 2] === tg.elem && w[i + 3] === 4)?.[0] ?? vec4.get(tg.elem);
		if (v === undefined) vec4.set(tg.elem, (v = bound++)), put(first, [4 << 16 | 23, v, tg.elem, 4]);
		repl.set(tg.j, [4 << 16 | 28, a, v, cst(tg.lenType, Math.ceil(tg.len / 4))]);
		lit.set(m.stride.get(a)[1], 16);
	}
	for (const e of edits) {
		const T = e.tg.lenType, c = m.cval.get(e.idx), it = m.type.get(e.idx);
		if (!m.ints.has(it)) return code;
		let q, r, b = e.idx;
		if (c !== undefined) (q = cst(T, c >>> 2)), (r = cst(T, c & 3));
		else {
			const ops = it === T ? [] : [4 << 16 | 124, T, (b = bound++), e.idx];
			ops.push(5 << 16 | 194, T, (q = bound++), b, cst(T, 2), 5 << 16 | 199, T, (r = bound++), b, cst(T, 3));
			put(e.i, ops);
		}
		const ins = [...w.subarray(e.i, e.i + (w[e.i] >>> 16))];
		ins.splice(e.k, 1, q, r);
		ins[0] += 1 << 16;
		repl.set(e.i, ins);
	}
	const out = [];
	for (let i = 0; i < w.length; ) {
		const n = i < 5 ? 1 : w[i] >>> 16 || 1;
		if (before.has(i)) out.push(...before.get(i));
		if (repl.has(i) && i >= 5) out.push(...repl.get(i));
		else for (let k = 0; k < n; k++) out.push(lit.has(i + k) ? lit.get(i + k) : w[i + k]);
		i += n;
	}
	out[3] = bound;
	return new Uint8Array(Uint32Array.from(out).buffer);
}
// KWVK-D3D9-B row 5: a shader that declares capability CullDistance (33) and not ClipDistance (32) gets them swapped:
// the CullDistance built-ins (4, variables and block members) become ClipDistance (3) and the unused ClipDistance ones
// (glslang's gl_PerVertex always lists both) become CullDistance, which the translator accepts while unused. A shader
// that uses both is left as it is.
function cullToClip(code) {
	if (code.length < 20 || code.length & 3) return code;
	const w = new Uint32Array(code.buffer.slice(code.byteOffset, code.byteOffset + code.length));
	if (w[0] !== 119734787) return code;
	const bis = [], caps = [];
	let clipCap = false;
	for (let i = 5; i < w.length && (w[i] & 65535) !== 54; i += w[i] >>> 16 || 1) {
		const op = w[i] & 65535;
		const bi = op === 71 && w[i + 2] === 11 ? i + 3 : op === 72 && w[i + 3] === 11 ? i + 4 : 0;
		if (bi && (w[bi] === 3 || w[bi] === 4)) bis.push(bi);
		if (op === 17 && w[i + 1] === 33) caps.push(i + 1);
		if (op === 17 && w[i + 1] === 32) clipCap = true;
	}
	if (!caps.length || clipCap) return code;
	for (const bi of bis) w[bi] = 7 - w[bi];
	for (const c of caps) w[c] = 32;
	return new Uint8Array(w.buffer);
}
const passes = [oneElementIndex, defaultIndexDrop, uboScan, uboTargets, uboChains, uboVec4].join('\n');
once('function spirv1dTo2d(code) {', `${passes}\nfunction spirv1dTo2d(code) {`);
once(
  '\t\tcode = spirv1dTo2d(code.slice());\n\t\tc.put(msg.id, {',
  '\t\tcode = uboVec4(defaultIndexDrop(oneElementIndex(spirv1dTo2d(code.slice()))));\n\t\tc.put(msg.id, {');
// KWVK-D3D9-A: the guest ICD reports occlusionQueryPrecise, so vkGetQueryPoolResults gives WebGPU's occlusion count
// (as vkCmdCopyQueryPoolResults already did), not 0/1. A count is also a valid result of an imprecise query.
once(
  '\t\t\tif (p.type === 0) {\n\t\t\t\tconst v = new BigUint64Array(out.buffer);\n\t\t\t\tfor (let i = 0; i < v.length; i++) v[i] = v[i] ? 1n : 0n;\n\t\t\t}\n',
  '',
);
// KWVK-GUEST-FIND: the canvas probe runs once per page, before the renderer's own device. [container-Chromium] 159
// (SwiftShader): the probe's OffscreenCanvas present ends the WebGPU instance, so every device alive at that moment is
// destroyed ("A valid external Instance reference no longer exists"). The probe ran beside each new renderer, so the
// renderer's device was lost at once, the guest ICD failed vkCreateInstance (VK_ERROR_INCOMPATIBLE_DRIVER) and vulkaninfo
// printed nothing. Devices made after the probe live; the answer does not change within a page, so it is kept.
once('async function probeCanvas(gpu) {', `let canvasProbe;
function probeCanvasOnce(gpu) {
	canvasProbe ??= probeCanvas(gpu);
	return canvasProbe;
}
async function probeCanvas(gpu) {`);
once('\t\t\t\tcanvas = probeCanvas(gpu);\n', '\t\t\t\tcanvas = Promise.resolve(await probeCanvasOnce(gpu));\n');
// KWVK-D3D9-B (path D rows 4-6, docs/briefs/DX9.md): the guest ICD reports fillModeNonSolid, shaderCullDistance and
// shaderStorageImageWriteWithoutFormat.
// Row 4, fillModeNonSolid. WebGPU has no polygon modes. A POINT pipeline's triangles are drawn as a point list (the same
// vertices). A LINE pipeline's triangles are drawn as a line list of their edges: a draw without indices takes a cached
// index buffer built on the CPU (list, strip or fan order); an indexed draw takes one built by a compute pass before its
// render pass (as the triangle fans are). Not the same as Vulkan: faces are not culled (the facing of a line is unknown),
// except cull mode FRONT_AND_BACK; lines are 1 pixel wide; a strip or fan with primitive restart pads its list with
// zero-length lines.
once(
  '\tif ((msg.rasterizationState || {}).polygonMode) c.log("kwvk: vkCreateGraphicsPipelines: ' +
    'polygon modes other than FILL are unsupported (drawn filled)");\n',
  '',
);
once(
  '\t\ttopology: topo,\n\t\tdynamic: new Set(',
  '\t\ttopology: topo,\n\t\tpolygonMode: [1, 2].includes(msg.rasterizationState?.polygonMode) ? ' +
    'msg.rasterizationState.polygonMode : 0,\n\t\tdynamic: new Set(',
);
once(
  '\tconst topo = TOPOLOGY[topoN];\n',
  '\tconst topo = p.polygonMode && topoN >= 3 && topoN <= 5 ? p.polygonMode === 1 ? "line-list" : "point-list" : TOPOLOGY[topoN];\n',
);
once('const tri = topo.startsWith("triangle");', 'const tri = topo.startsWith("triangle") || !!p.polygonMode && topoN >= 3 && topoN <= 5;');
once(
  'return !!p && (effectiveExt(p, this.ext).topology ?? p.topology) === 5;',
  `return !!p && !p.polygonMode && (effectiveExt(p, this.ext).topology ?? p.topology) === 5;
	}
	wire() { // 1: a LINE pipeline drawing triangles (their edges are drawn); 0 otherwise
		const p = this.gfx.pipeline;
		if (p?.polygonMode !== 1) return 0;
		const t = effectiveExt(p, this.ext).topology ?? p.topology;
		return t >= 3 && t <= 5 ? 1 : 0;
	}
	wireLists = new Map();
	wireIndices(kind, n) { // the edges of triangles 0..n-1 without indices, in list (0), strip (1) or fan (2) order
		const prims = kind === 0 ? Math.floor(n / 3) : Math.max(0, n - 2);
		const all = this.c.r.wireIndex ||= [];
		let w = all[kind];
		if (!w || w.prims < prims) {
			if (w) this.scratch.push(w.buf);
			const count = Math.max(1024, 1 << Math.ceil(Math.log2(prims || 1)));
			const buf = this.dev.createBuffer({ size: count * 24, usage: BU.INDEX, mappedAtCreation: true, label: "kwvk wireframe indices" });
			const a = new Uint32Array(buf.getMappedRange());
			for (let i = 0; i < count; i++) {
				const x = kind === 0 ? 3 * i : kind === 1 ? i : 0, y = kind === 0 ? 3 * i + 1 : i + 1, z = kind === 0 ? 3 * i + 2 : i + 2;
				a.set([x, y, y, z, z, x], i * 6);
			}
			buf.unmap();
			all[kind] = w = { buf, prims: count };
		}
		return { ib: { buf: w.buf, offset: 0, format: "uint32" }, count: 6 * prims };
	}
	prepareWires(jobs) {
		let total = 0;
		const at = jobs.map((j) => {
			const o = total;
			total += alignUp(j.out * 4, ALIGN);
			return o;
		});
		const out = this.dev.createBuffer({ size: total, usage: BU.INDEX | BU.STORAGE, label: "kwvk wireframe lists" });
		this.scratch.push(out);
		const h = wirePipeline(this.c);
		const pass = this.enc.beginComputePass({ label: "kwvk wireframe lists" });
		pass.setPipeline(h.pipeline);
		jobs.forEach((j, n) => {
			const isz = j.ib.format === "uint16" ? 2 : 4;
			const start = j.ib.offset + j.first * isz;
			const base = alignDown(start, ALIGN);
			const size = Math.min(alignUp(start - base + j.count * isz, 4), j.ib.buf.size - base);
			if (!(size > 0)) return;
			const pb = this.params(new Uint32Array([start - base, j.count, isz, j.restart ? 1 : 0, size >> 2, j.kind, j.out, 0]), false);
			pass.setBindGroup(0, this.dev.createBindGroup({ layout: h.bgl, entries: [
				{ binding: 0, resource: { buffer: j.ib.buf, offset: base, size } },
				{ binding: 1, resource: { buffer: out, offset: at[n], size: j.out * 4 } },
				{ binding: 2, resource: { buffer: pb.buf, offset: pb.offset, size: pb.size } }
			] }));
			pass.dispatchWorkgroups(1);
			this.wireLists.set(j.i, { ib: j.ib, buf: out, offset: at[n], count: j.out });
		});
		pass.end();
	}
	wireLog(what) {
		if (this.c.wireLogged) return;
		this.c.wireLogged = true;
		this.c.log(\`kwvk: \${what} in polygon mode LINE: drawn as a line list of its indices (logged once)\`);`);
once('\t\tthis.fanLists.clear();\n', '\t\tthis.fanLists.clear();\n\t\tthis.wireLists.clear();\n\t\tconst wires = [];\n');
once(
  '\t\t\t} else if (kc === "vkCmdDrawIndexed" && p && ib && (effectiveExt(p, ext).topology ?? p.topology) === 5) {',
  `			} else if (kc === "vkCmdDrawIndexed" && p?.polygonMode === 1 && ib && [3, 4, 5].includes(effectiveExt(p, ext).topology ?? p.topology)) {
				const count = k.indexCount;
				const first = k.firstIndex || 0;
				const kind = (effectiveExt(p, ext).topology ?? p.topology) - 3;
				if (!(Number.isInteger(count) && count >= 3 && count <= 1 << 24 && Number.isInteger(first) && first >= 0)) continue;
				const restart = kind > 0 && !!p.msg?.inputAssemblyState?.primitiveRestartEnable;
				wires.push({ i, ib, first, count, kind, restart, out: 6 * (kind === 0 ? Math.floor(count / 3) : count - 2) });
			} else if (kc === "vkCmdDrawIndexed" && p && !p.polygonMode && ib && (effectiveExt(p, ext).topology ?? p.topology) === 5) {`);
once('\t\tif (!jobs.length) return;\n\t\tlet total = 0;', '\t\tif (wires.length) this.prepareWires(wires);\n\t\tif (!jobs.length) return;\n\t\tlet total = 0;');
once('\t\t\t\tif (this.fan()) {\n\t\t\t\t\tif (!(k.vertexCount >= 0', `				if (this.wire()) {
					if (!(k.vertexCount >= 0 && k.vertexCount <= 1 << 22)) throw new Error("wireframe vertex count out of range");
					const t = effectiveExt(this.gfx.pipeline, this.ext).topology ?? this.gfx.pipeline.topology;
					const wi = this.wireIndices(t - 3, k.vertexCount);
					if (this.flushDraw(true, wi.ib)) this.pass.drawIndexed(wi.count, k.instanceCount ?? 1, 0, k.firstVertex || 0, k.firstInstance || 0);
				} else if (this.fan()) {
					if (!(k.vertexCount >= 0`);
once('\t\t\t\tif (this.fan()) {\n\t\t\t\t\tconst f = this.fanLists.get(this.index);', `				if (this.wire()) {
					const f = this.wireLists.get(this.index);
					const ib = this.ib;
					if (f && ib && f.ib.buf === ib.buf && f.ib.offset === ib.offset && f.ib.format === ib.format) {
						if (this.flushDraw(true, { buf: f.buf, offset: f.offset, format: "uint32" }))
							this.pass.drawIndexed(f.count, k.instanceCount ?? 1, 0, k.vertexOffset || 0, k.firstInstance || 0);
						break;
					}
					if (k.indexCount >= 3) this.wireLog("vkCmdDrawIndexed not rewritten before its render pass");
				}
				if (this.fan()) {
					const f = this.fanLists.get(this.index);`);
const fanIndirect = '\t\t\t\tif (this.fan()) this.c.log("kwvk: indirect draws of triangle fans are unsupported (drawn as lists)");';
once(fanIndirect, `${fanIndirect}\n\t\t\t\tif (this.wire()) this.wireLog("an indirect draw");`);
once('function fanPipeline(c) {', `function wirePipeline(c) { // triangle indices (list, strip or fan) -> the line list of their edges
	let h = c.r.helpers.get("wirelists");
	if (h) return h;
	const dev = c.dev;
	const module = dev.createShaderModule({ label: "kwvk wireframe lists", code: \`
struct P { start: u32, count: u32, isz: u32, restart: u32, words: u32, kind: u32, total: u32, pad: u32 }
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@group(0) @binding(2) var<uniform> p: P;
var<private> o: u32 = 0u;
fn index(k: u32) -> u32 {
	let b = p.start + k * p.isz;
	let w = b >> 2u;
	if (w >= p.words) { return 0u; }
	if (p.isz == 2u) { return (src[w] >> ((b & 2u) * 8u)) & 0xffffu; }
	return src[w];
}
fn edges(x: u32, y: u32, z: u32) {
	if (o + 6u > p.total) { return; }
	dst[o] = x; dst[o + 1u] = y; dst[o + 2u] = y; dst[o + 3u] = z; dst[o + 4u] = z; dst[o + 5u] = x;
	o += 6u;
}
@compute @workgroup_size(1) fn main() {
	let rv = select(0xffffffffu, 0xffffu, p.isz == 2u);
	var have = 0u;
	var a = 0u;
	var b = 0u;
	for (var k = 0u; k < p.count; k++) {
		let v = index(k);
		if (p.restart != 0u && v == rv) { have = 0u; continue; }
		if (have == 0u) { a = v; }
		else if (have == 1u) { b = v; }
		else {
			edges(a, b, v);
			if (p.kind == 0u) { have = 0u; continue; }
			if (p.kind == 1u) { a = b; }
			b = v;
		}
		have += 1u;
	}
	for (; o < p.total; o++) { dst[o] = a; }
}\` });
	const bgl = dev.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: 4, buffer: { type: "read-only-storage" } },
		{ binding: 1, visibility: 4, buffer: { type: "storage" } },
		{ binding: 2, visibility: 4, buffer: { type: "uniform" } }
	] });
	h = { pipeline: dev.createComputePipeline({ layout: dev.createPipelineLayout({ bindGroupLayouts: [bgl] }), compute: { module, entryPoint: "main" } }), bgl };
	c.r.helpers.set("wirelists", h);
	return h;
}
function fanPipeline(c) {`);
// Row 5, shaderCullDistance. WebGPU has no cull distances: cullToClip turns a shader's cull distances into clip distances
// (naga refuses the CullDistance capability). A primitive with every vertex out (a distance < 0) is dropped, as Vulkan
// does; one only partly out is clipped at distance 0, where Vulkan draws it whole. The ICD reports the feature only where
// clip-distances exists. A shader that uses both clip and cull distances is left as it is (the translator refuses it).
once('function spirv1dTo2d(code) {', `${cullToClip}\nfunction spirv1dTo2d(code) {`);
const chain = 'uboVec4(defaultIndexDrop(oneElementIndex(spirv1dTo2d(code.slice()))))';
once(`code = ${chain};`, `code = cullToClip(${chain});`);
// Row 6, shaderStorageImageWriteWithoutFormat: nothing to patch. The renderer already compiles a pipeline per format of
// the bound storage image views (storageVariant, cached per format key) and the translator types an Unknown-format
// storage image with it (format.<set>.<binding>).
// KWVK-7A (path D row 7a, docs/briefs/DX9.md): dense shader locations per graphics pipeline. DXVK's D3D9 numbers a shader's
// inputs and outputs by global linker slots (dxso_util.cpp RegisterLinkerSlot, up to 32), so a pipeline that uses 3 vertex
// inputs can have them at locations 16-20, which WebGPU refuses (shaderLocation < maxVertexAttributes, 16); and its
// fixed-function pipelines list attributes 0-17 (most on its stride-0 dummy binding 16) for a shader whose inputs stop at
// 12. Only when a pipeline has a location at or past the limit (a shader input or an attribute), its vertex inputs (and
// the matching VkVertexInputAttributeDescription locations) are renumbered to 0..N-1 in order (kept as they are when all
// are below it), and likewise the vertex outputs and fragment inputs together (maxInterStageShaderVariables), in the
// SPIR-V before translation; attributes no kept input reads are dropped. Only the inputs the entry point reads count
// (an OpLoad or access chain in a function reachable from it): the others leave the interface with their attributes.
// If more than the limit are read, inputs whose attributes read the same data (binding, offset, format and type) merge
// into one. A pipeline that still uses more locations than the limit is refused with a clear error. Pipelines within
// the limits are left exactly as before.
once("function fragmentInputs(code) {", `function idOperands(w, i) { // word indexes of the operands that can be ids (literals of common instructions skipped)
	const op = w[i] & 65535, n = w[i] >>> 16 || 1;
	const end = Math.min(n, { 61: 4, 62: 3, 63: 3, 79: 5, 81: 4, 82: 5, 246: 3, 247: 2, 251: 3 }[op] || n), r = [];
	for (let k = 1; k < end; k++) if (op !== 12 || k !== 4) r.push(i + k);
	return r;
}
function shaderLocations(code) { // module-scope Input (1) and Output (3) variables with a Location: [location, span]
	const out = { in: [], out: [], vars: [] }; // vars: the inputs, [id, location, span, pointer type, read, pinned]
	if (code.length < 20 || code.length & 3) return out;
	const w = new Uint32Array(code.buffer.slice(code.byteOffset, code.byteOffset + code.length));
	if (w[0] !== 119734787) return out;
	const loc = new Map(), ptr = new Map(), span = new Map(), konst = new Map(), vars = [], entry = [], pinned = new Set();
	let i = 5;
	for (; i < w.length; ) {
		const op = w[i] & 65535, n = w[i] >>> 16 || 1;
		if (op === 71 && w[i + 2] === 30) loc.set(w[i + 1], w[i + 3]);
		else if (op === 71 && w[i + 2] === 31) pinned.add(w[i + 1]);
		else if (op === 15) entry.push(w[i + 2]);
		else if (op === 43) konst.set(w[i + 2], w[i + 3]);
		else if (op === 24) span.set(w[i + 1], w[i + 3]);
		else if (op === 28) span.set(w[i + 1], (span.get(w[i + 2]) || 1) * (konst.get(w[i + 3]) || 1));
		else if (op === 32) ptr.set(w[i + 1], w[i + 3]);
		else if (op === 59 && (w[i + 3] === 1 || w[i + 3] === 3)) vars.push([w[i + 2], w[i + 1], w[i + 3]]);
		else if (op === 54) break;
		i += n;
	}
	const inputs = new Set(vars.filter((v) => v[2] === 1).map((v) => v[0])), fns = new Map();
	let fn;
	for (; i < w.length; ) { // the inputs each function loads or indexes, and the functions it calls
		const op = w[i] & 65535, n = w[i] >>> 16 || 1;
		if (op === 54) fns.set(w[i + 2], (fn = { calls: [], refs: new Set() }));
		else if (op === 57 && fn) fn.calls.push(w[i + 3]);
		for (const k of op === 54 ? [] : idOperands(w, i)) {
			if (!fn || !inputs.has(w[k])) continue;
			fn.refs.add(w[k]);
			if (!(k === i + 3 && (op === 61 || (op >= 65 && op <= 67))) && !(k === i + 2 && op === 63)) pinned.add(w[k]);
		}
		i += n;
	}
	const read = new Set(), seen = new Set(entry);
	for (const id of seen) fns.get(id)?.refs.forEach((x) => read.add(x)), fns.get(id)?.calls.forEach((x) => seen.add(x));
	for (const [id, type, sc] of vars) {
		const l = loc.get(id);
		if (l === void 0) continue;
		const n = span.get(ptr.get(type)) || 1;
		out[sc === 1 ? "in" : "out"].push([l, n]);
		if (sc === 1) out.vars.push([id, l, n, type, +read.has(id), +pinned.has(id)]);
	}
	return out;
}
function vertexInputs(locs, vi, limit) { // past the limit: the inputs the shader reads, minus those that read the same data as another
	const attrs = vi?.vertexAttributeDescriptions || []; // DXVK lists attributes 0-17 for a shader with no input past 12
	if (!locs.in.some(([l, n]) => l + n > limit) && !attrs.some((a) => a.location >= limit)) return void 0;
	const read = locs.vars.filter((v) => v[4]), drop = locs.vars.filter((v) => !v[4]).map((v) => v[0]), alias = {};
	let kept = read;
	if (read.reduce((s, v) => s + v[2], 0) > limit) { // merge inputs on the same binding, offset and format (DXVK's dummy binding)
		const attr = new Map(attrs.map((a) => [a.location, a])), first = new Map();
		kept = read.filter(([id, l, n, type, , pinned]) => {
			const a = attr.get(l), key = a && [a.binding, a.offset, a.format, type].join();
			if (n !== 1 || pinned || !a) return true;
			if (!first.has(key)) return first.set(key, id), true;
			alias[id] = first.get(key);
			return false;
		});
	}
	return { list: kept.map((v) => [v[1], v[2]]), drop, alias };
}
function trimInputs(code, drop, alias) { // inputs out of the interface: unread ones, and merged ones (their uses go to the kept input)
	const w = new Uint32Array(code.buffer.slice(code.byteOffset, code.byteOffset + code.length));
	const gone = new Set([...(drop || []), ...Object.keys(alias || {}).map(Number)]), out = [...w.subarray(0, 5)];
	const nul = (x) => !(x & 255 && x & 65280 && x & 16711680 && x & 4278190080), used = new Set();
	let body = false;
	for (let i = 5; i < w.length; i += w[i] >>> 16 || 1) { // unread inputs still used by a function no entry point calls
		if ((w[i] & 65535) === 54) body = true;
		if (body) for (const k of idOperands(w, i)) if (gone.has(w[k]) && alias?.[w[k]] === void 0) used.add(w[k]);
	}
	body = false;
	for (let i = 5; i < w.length; ) {
		const op = w[i] & 65535, n = w[i] >>> 16 || 1;
		let ins = [...w.subarray(i, i + n)];
		i += n;
		if (op === 54) body = true;
		const id = op === 59 ? ins[2] : op === 71 || op === 5 ? ins[1] : 0;
		if (!body && gone.has(id) && !used.has(id)) continue; // the variable, its decorations and name
		if (op === 15) {
			let k = 3;
			while (k < ins.length && !nul(ins[k])) k++;
			ins = [...ins.slice(0, k + 1), ...ins.slice(k + 1).filter((x) => !gone.has(x))];
			ins[0] = (ins.length << 16) | op;
		}
		const k = !body || !alias ? 0 : op === 63 ? 2 : op === 61 || (op >= 65 && op <= 67) ? 3 : 0;
		if (k && alias[ins[k]] !== void 0) ins[k] = alias[ins[k]];
		out.push(...ins);
	}
	return new Uint8Array(Uint32Array.from(out).buffer);
}
function denseLocations(list, limit, what, always) { // undefined when every location is below the limit, else { old: new }
	if (!list.some(([l, n]) => l + n > limit)) { // all below: unchanged (always: as a map, so other attributes drop)
		if (!always) return void 0;
		const map = {};
		for (const [l, n] of list) for (let k = 0; k < n; k++) map[l + k] = l + k;
		return map;
	}
	const at = new Map();
	for (const [l, n] of list) at.set(l, Math.max(at.get(l) || 0, n));
	const map = {};
	let next = 0;
	for (const l of [...at.keys()].sort((a, b) => a - b)) for (let k = 0; k < at.get(l); k++) if (map[l + k] === void 0) map[l + k] = next++;
	if (next > limit) throw new Error(\`\${what} use \${next} locations, more than WebGPU's limit of \${limit}\`);
	return map;
}
function remapLocations(code, sc, map) { // the Location of each module-scope variable of storage class sc, through map
	const w = new Uint32Array(code.buffer.slice(code.byteOffset, code.byteOffset + code.length));
	const vars = new Set(), decos = [];
	for (let i = 5; i < w.length; ) {
		const op = w[i] & 65535, n = w[i] >>> 16 || 1;
		if (op === 71 && w[i + 2] === 30) decos.push(i + 3);
		else if (op === 59 && w[i + 3] === sc) vars.add(w[i + 2]);
		else if (op === 54) break;
		i += n;
	}
	for (const d of decos) if (vars.has(w[d - 2]) && map[w[d]] !== void 0) w[d] = map[w[d]];
	return new Uint8Array(w.buffer);
}
function pipelineLocations(c, msg) { // the per-stage translate options of a graphics pipeline, undefined when none is needed
	const vst = (msg.stages || []).find((x) => x.stage === 1);
	const vm = vst && c.objs.get(vst.module);
	if (vm?.t !== "shader") return void 0;
	const fst = (msg.stages || []).find((x) => x.stage === 16);
	const fm = fst && c.objs.get(fst.module);
	const lim = c.dev.limits || {};
	vm.locs ||= shaderLocations(vm.code);
	const vlim = lim.maxVertexAttributes || 16, vsel = vertexInputs(vm.locs, msg.vertexInputState, vlim);
	const vin = denseLocations(vsel ? vsel.list : vm.locs.in, vlim, "vertex shader inputs", !!vsel);
	if (fm?.t === "shader") fm.locs ||= shaderLocations(fm.code);
	const fin = fm?.t === "shader" ? fm.locs.in : [];
	const io = denseLocations([...vm.locs.out, ...fin], lim.maxInterStageShaderVariables || 16, "vertex outputs and fragment inputs");
	if (!vin && !io) return void 0;
	const trim = vsel && (vsel.drop.length || Object.keys(vsel.alias).length) && { inDrop: vsel.drop, inAlias: vsel.alias };
	return { vertex: { ...vin && { locIn: vin }, ...trim, ...io && { locOut: io } }, fragment: io && { locIn: io }, io };
}
function relinkLocations(inputs, io) { // the fragment inputs' interpolation, keyed by their new locations
	return io ? Object.fromEntries(Object.entries(inputs).map(([l, v]) => [io[l] ?? l, v])) : inputs;
}
function fragmentInputs(code) {`);
once(
  "\t\t\tconst { relink, keepReadOnly, ...topts } = opts;\n\t\t\ttry {\n\t\t\t\tres = this.r.shaders.translate(m.code, topts);",
  "\t\t\tconst { relink, keepReadOnly, locIn, locOut, inDrop, inAlias, ...topts } = opts;\n\t\t\ttry {\n\t\t\t\tlet code = m.code;\n" +
    "\t\t\t\tif (inDrop) code = trimInputs(code, inDrop, inAlias);\n" +
    "\t\t\t\tif (locIn) code = remapLocations(code, 1, locIn);\n\t\t\t\tif (locOut) code = remapLocations(code, 3, locOut);\n" +
    "\t\t\t\tres = this.r.shaders.translate(code, topts);",
);
once("\t\tconst out = [];\n\t\tlet arrays;\n", "\t\tconst out = [];\n\t\tconst locs = pipelineLocations(this, msg);\n\t\tlet arrays;\n");
const flip = "\t\t\tif (kind === \"vertex\") opts.flipY = !this.noFlip;\n";
once(flip, flip + "\t\t\tif (locs?.[kind]) Object.assign(opts, locs[kind]);\n");
once(
  "if (Object.keys(fm.inputs).length) opts.relink = fm.inputs;",
  "if (Object.keys(fm.inputs).length) opts.relink = relinkLocations(fm.inputs, locs?.io);",
);
const vi = "\tconst vi = msg.vertexInputState || {};\n";
once(vi, vi + "\tconst locIn = stages.find((st) => st.kind === \"vertex\")?.opts.locIn;\n");
once(
  "filter((a) => a.binding === b.binding).map((a) => {",
  "filter((a) => a.binding === b.binding && (!locIn || locIn[a.location] !== void 0)).map((a) => {",
);
once("shaderLocation: a.location", "shaderLocation: locIn ? locIn[a.location] : a.location");
// KWVK-7C (path D, docs/briefs/DX9.md): a vertex binding with no buffer bound reads zeros. DXVK's D3D9 fixed-function
// pipeline puts the attributes its vertex declaration lacks on stream 16 (NullStreamIdx), compacts it to binding 1 with
// stride 0, and binds VK_NULL_HANDLE there (Vulkan's null descriptor: reads give zeros). WebGPU refuses the draw
// ("vertex binding 1 not bound"): the renderer binds a zeroed buffer of the binding's shape instead, and a null handle in
// vkCmdBindVertexBuffers clears the binding it names.
once(
  '\t\t\t\t\tconst binding = (k.firstBinding || 0) + i;\n\t\t\t\t\tif (!id) return;\n',
  '\t\t\t\t\tconst binding = (k.firstBinding || 0) + i;\n\t\t\t\t\tif (!id) {\n\t\t\t\t\t\tthis.vbs.delete(binding);\n\t\t\t\t\t\treturn;\n\t\t\t\t\t}\n',
);
once('\tvbs = /* @__PURE__ */ new Map();\n\tib;\n', '\tvbs = /* @__PURE__ */ new Map();\n\tzeroVBs = /* @__PURE__ */ new Map();\n\tib;\n');
once(
  '\t\tp.buffers.forEach((b, slot) => {\n\t\t\tconst vb = this.vbs.get(b.binding);\n\t\t\tif (!vb) throw new Error(`vertex binding ${b.binding} not bound`);\n',
  '\t\tp.buffers.forEach((b, slot) => {\n\t\t\tconst vb = this.vbs.get(b.binding) || this.nullVB(b);\n',
);
once(
  '\t\treturn true;\n\t}\n\tcomputePass() {\n',
  '\t\treturn true;\n\t}\n' +
    '\tnullVB(b) { // item KWVK-7C: a pipeline vertex binding with no buffer bound (VK_NULL_HANDLE: Vulkan\'s null descriptor, DXVK\'s dummy stream 16 for the attributes a vertex declaration lacks) reads zeros. WebGPU refuses the draw without a bound buffer: bind a zeroed one, the same values robustBufferAccess gives. DXVK\'s dummy binding has stride 0, so the buffer is small.\n' +
    '\t\tconst d = b.desc;\n' +
    '\t\tlet end = 0;\n' +
    '\t\tfor (const a of d.attributes) {\n' +
    '\t\t\tconst m = /^(float32|uint32|sint32|float16|unorm16|snorm16|uint16|sint16|unorm8|snorm8|uint8|sint8)x?([234])?/.exec(a.format);\n' +
    '\t\t\tconst bytes = m ? ({ float32: 4, uint32: 4, sint32: 4 }[m[1]] || (m[1].endsWith("16") ? 2 : 1)) * (m[2] ? +m[2] : 1) : 4;\n' +
    '\t\t\tend = Math.max(end, a.offset + bytes);\n' +
    '\t\t}\n' +
    '\t\tconst size = Math.min(1 << 20, Math.ceil(Math.max(32, end + d.arrayStride * 4096) / 4) * 4);\n' +
    '\t\tlet vb = this.zeroVBs.get(size);\n' +
    '\t\tif (!vb) {\n' +
    '\t\t\tvb = {\n' +
    '\t\t\t\tbuf: this.dev.createBuffer({\n' +
    '\t\t\t\t\tsize,\n' +
    '\t\t\t\t\tusage: BU.VERTEX,\n' +
    '\t\t\t\t\tlabel: "kwvk zero vertex buffer"\n' +
    '\t\t\t\t}),\n' +
    '\t\t\t\toffset: 0\n' +
    '\t\t\t};\n' +
    '\t\t\tthis.zeroVBs.set(size, vb);\n' +
    '\t\t\tthis.c.log(`kwvk: vertex binding ${b.binding} not bound: a zero buffer is bound (null descriptor, ${size} bytes)`);\n' +
    '\t\t}\n' +
    '\t\treturn vb;\n' +
    '\t}\n' +
    '\tcomputePass() {\n',
);
fs.writeFileSync(f, s);
console.log(
  `${f}: ICD-BIN binary command records, CTS-CRASH device losts (groups A-F), VK-LOST-HANG, ` +
    'VK-FIXES (null descriptors, one-element arrays), GL-ZINK-PRESENT (default Index 0), GL-ZINK-WEBKIT (stride-16 uniforms), ' +
    'KWVK-D3D9-A (occlusion counts), KWVK-GUEST-FIND (canvas probe once, before the device), ' +
    'KWVK-D3D9-B (polygon modes LINE and POINT, cull distances as clip distances), ' +
    'KWVK-7A (dense shader locations per pipeline), KWVK-7C (zero vertex buffer for a binding with no buffer bound)',
);
