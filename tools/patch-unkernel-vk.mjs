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
fs.writeFileSync(f, s);
console.log(`${f}: ICD-BIN binary command records, CTS-CRASH depth/stencil copies`);
