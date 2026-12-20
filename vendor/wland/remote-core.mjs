
export const FRAME_CALL = 15;
export const FRAME_EVENT = 16;
export const FRAME_SURFACE = 17;

export const SURFACE_LEN = 65;
const FRAME_CONN_OPEN = 3, FRAME_CONN_CLOSE = 4, FRAME_HANDLE_OPEN = 8, FRAME_HANDLE_CLOSE = 9;
const FRAME_ACK = 11, FRAME_FEATURE = 12;
const SURFACE_DESTROYED = 0xffffffff;
const MAX_MIME = 256, MAX_MIMES = 32, MAX_SELECTION = 64 << 20;


const CALLS = {
	wland_init: [1, "iiu"],
	wland_set_gpu_source: [2, "u"],
	wland_set_dpr: [3, "ii"],
	wland_desktop_size: [4, "ii"],
	wland_set_suspended: [5, "u"],
	wland_pointer_enter: [6, "uuii"],
	wland_pointer_leave: [7, "u"],
	wland_pointer_motion: [8, "uuiiiiiid"],
	wland_pointer_lock_granted: [9, "uu"],
	wland_pointer_lock_lost: [10, "u"],
	wland_pointer_button: [11, "uuuu"],
	wland_pointer_axis: [12, "uuuii"],
	wland_keyboard_enter: [13, "uu"],
	wland_keyboard_leave: [14, "u"],
	wland_key: [15, "uuuu"],
	wland_keyboard_locks: [16, "u"],
	wland_set_maximized: [19, "uuuu"],
	wland_set_fullscreen: [20, "uuuu"],
	wland_set_minimized: [21, "uuu"],
	wland_popup_dismiss: [22, "uu"],
	wland_request_resize: [23, "uuiiu"],
	wland_drag_motion: [24, "uuuii"],
	wland_drag_drop: [25, "u"],
	wland_drag_cancel: [26, ""],
	wland_close: [29, "uu"],
	wland_set_bounds: [30, "iiii"],
	wland_set_visible: [31, "uuu"],
	wland_set_tiled: [32, "uuuiiu"],
	wland_set_window_position: [33, "uuii"],
	wland_touch_down: [34, "uuuiii"],
	wland_touch_motion: [35, "uuiii"],
	wland_touch_up: [36, "uui"],
	wland_touch_frame: [37, "u"],
	wland_touch_cancel: [38, "u"]
};
const OP_PREEDIT = 17, OP_COMMIT_STRING = 18, OP_SET_SELECTION = 27, OP_READ_SELECTION = 28;
const OP_DRAG_BEGIN = 39, OP_DRAG_DATA = 40, OP_SET_KEYMAP = 41;

export function encodeCall(op, kinds, args, type = FRAME_CALL) {
	let len = 0;
	for (let i = 0; i < kinds.length; i++) {
		const k = kinds[i];
		len += k === "d" ? 8 : k === "b" ? 4 + args[i].length : 4;
	}
	const out = new Uint8Array(7 + len);
	const dv = new DataView(out.buffer);
	out[0] = type;
	dv.setUint16(1, op, true);
	dv.setUint32(3, len, true);
	let at = 7;
	for (let i = 0; i < kinds.length; i++) {
		const k = kinds[i], v = args[i];
		if (k === "b") {
			const b = v;
			dv.setUint32(at, b.length, true);
			out.set(b, at + 4);
			at += 4 + b.length;
		} else if (k === "d") {
			dv.setFloat64(at, Number(v), true);
			at += 8;
		} else {
			if (k === "u") dv.setUint32(at, Number(v) >>> 0, true);
			else dv.setInt32(at, Number(v) | 0, true);
			at += 4;
		}
	}
	return out;
}

class Args {
	dv;
	bytes;
	at;
	end;
	constructor(bytes, start, end) {
		this.bytes = bytes;
		this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.at = start;
		this.end = end;
	}
	need(n) {
		if (this.at + n > this.end) throw new RangeError("short");
		const at = this.at;
		this.at += n;
		return at;
	}
	u32() {
		return this.dv.getUint32(this.need(4), true);
	}
	i32() {
		return this.dv.getInt32(this.need(4), true);
	}
	data() {
		const n = this.u32();
		const at = this.need(n);
		return this.bytes.subarray(at, at + n);
	}
}

export function createRemoteCore(options) {
	const { real, env, send, frameLen, log } = options;
	const surfaces = new Map();
	let positionsDirty = false;
	let locks = options.locks & 3;
	let selection = {
		conn: 0,
		mimes: []
	};
	const dec = new TextDecoder();
	const enc = new TextEncoder();
	
	
	const fixedAlloc = real.wland_alloc(32);
	const placeAt = fixedAlloc + 3 & ~3, geometryAt = placeAt + 12;
	if (!fixedAlloc) log("remote core: wland_alloc failed");
	const mem = (ptr, len) => new Uint8Array(real.memory.buffer, ptr, len);
	const call = (op, kinds, ...args) => {
		send(encodeCall(op, kinds, args));
		return 0;
	};
	
	
	function inWasm(bytes, fn) {
		const size = bytes.length + 4;
		const p = real.wland_alloc(size);
		if (!p) {
			log("remote core: wland_alloc failed");
			return;
		}
		const at = p + 3 & ~3;
		mem(at, bytes.length).set(bytes);
		try {
			fn(at, bytes.length);
		} finally {
			real.wland_free(p, size);
		}
	}
	const record = (conn, surface) => surfaces.get(`${conn >>> 0}:${surface >>> 0}`);
	const getter = (field) => (conn, surface) => record(conn, surface)?.[field] ?? 0;
	function surfaceFrame(dv, off) {
		const f = (i) => dv.getInt32(off + 1 + i * 4, true);
		const u = (i) => dv.getUint32(off + 1 + i * 4, true);
		const key = `${u(0)}:${u(1)}`;
		const rec = {
			role: u(2),
			scale: f(3),
			viewW: f(4),
			viewH: f(5),
			state: u(6),
			root: u(7),
			parent: u(8),
			x: f(9),
			y: f(10),
			z: f(11),
			gx: f(12),
			gy: f(13),
			gw: f(14),
			gh: f(15)
		};
		const old = surfaces.get(key);
		if (old && (old.x !== rec.x || old.y !== rec.y || old.z !== rec.z)) positionsDirty = true;
		surfaces.set(key, rec);
	}
	function dropConn(conn) {
		const prefix = `${conn}:`;
		for (const key of surfaces.keys()) if (key.startsWith(prefix)) surfaces.delete(key);
	}
	function event(op, a) {
		switch (op) {
			case 1: return inWasm(a.data(), (p, n) => env.js_log(p, n));
			case 2: {
				const conn = a.u32(), surface = a.u32();
				return inWasm(a.data(), (p, n) => env.js_set_title(conn, surface, p, n));
			}
			case 3: {
				const conn = a.u32(), surface = a.u32(), value = a.u32();
				env.js_surface_event(conn, surface, value);
				
				if (value === SURFACE_DESTROYED) surfaces.delete(`${conn}:${surface}`);
				return;
			}
			case 4: {
				const conn = a.u32(), surface = a.u32(), kind = a.u32(), value = a.u32();
				return env.js_interactive(conn, surface, kind, value);
			}
			case 5: {
				const conn = a.u32(), shape = a.u32();
				return env.js_cursor_shape(conn, shape);
			}
			case 6: {
				const conn = a.u32(), surface = a.u32(), hx = a.i32(), hy = a.i32();
				return env.js_cursor_surface(conn, surface, hx, hy);
			}
			case 7: {
				const conn = a.u32(), active = a.u32(), x = a.i32(), y = a.i32(), w = a.i32(), h = a.i32();
				return env.js_text_input(conn, active, x, y, w, h);
			}
			case 8: {
				const conn = a.u32(), surface = a.u32(), infinite = a.u32(), n = a.u32();
				if (n > (a.end - a.at) / 16) throw new RangeError("short");
				const at = a.need(n * 16);
				return inWasm(a.bytes.subarray(at, at + n * 16), (p) => env.js_input_region(conn, surface, infinite, p, n));
			}
			case 9: {
				const conn = a.u32(), surface = a.u32();
				return env.js_pointer_lock(conn, surface);
			}
			case 10: {
				const conn = a.u32(), mimes = a.data();
				selection = {
					conn,
					mimes: mimes.length ? dec.decode(mimes).split("\0") : []
				};
				return inWasm(mimes, (p, n) => env.js_selection(conn, p, n));
			}
			case 11: {
				const id = a.u32(), status = a.u32();
				return inWasm(a.data(), (p, n) => env.js_selection_data(id, status, p, n));
			}
			case 12:
				locks = a.u32() & 3;
				return;
			case 13: return options.synced();
			case 14: {
				const conn = a.u32(), surface = a.u32();
				return inWasm(a.data(), (p, n) => env.js_set_app_id(conn, surface, p, n));
			}
			case 15: {
				const conn = a.u32(), surface = a.u32(), minW = a.i32(), minH = a.i32(), maxW = a.i32(), maxH = a.i32();
				return env.js_size_limits(conn, surface, minW, minH, maxW, maxH);
			}
			case 16: {
				const conn = a.u32(), surface = a.u32(), decorated = a.u32();
				return env.js_decoration(conn, surface, decorated);
			}
			case 17: {
				const conn = a.u32(), surface = a.u32(), serial = a.u32(), w = a.i32(), h = a.i32(), states = a.u32(), cause = a.u32();
				return env.js_configure(conn, surface, serial, w, h, states, cause);
			}
			case 18: {
				const conn = a.u32(), surface = a.u32(), serial = a.u32(), w = a.i32(), h = a.i32();
				return env.js_acked(conn, surface, serial, w, h);
			}
			case 19: {
				const conn = a.u32(), bound = a.u32();
				return env.js_touch_bound(conn, bound);
			}
			case 20: return env.js_drag_action(a.u32());
			default: return;
		}
	}
	function onFrame(ptr, len) {
		
		const bytes = mem(ptr, len).slice();
		const dv = new DataView(bytes.buffer);
		let off = 0;
		while (off < len) {
			const n = frameLen(dv, off, len);
			if (n <= 0 || off + n > len) {
				log(`session: bad frame at ${off} (${len}B run): rest dropped`);
				return 0;
			}
			const t = bytes[off];
			switch (t) {
				case FRAME_EVENT: {
					const op = dv.getUint16(off + 1, true);
					try {
						event(op, new Args(bytes, off + 7, off + n));
					} catch (e) {
						if (!(e instanceof RangeError)) throw e;
						log(`session: EVENT ${op} with ${n - 7} bytes of arguments: too short, skipped`);
					}
					break;
				}
				case FRAME_SURFACE:
					surfaceFrame(dv, off);
					break;
				case FRAME_CONN_OPEN: break;
				case FRAME_CONN_CLOSE: {
					const conn = dv.getUint32(off + 1, true);
					dropConn(conn);
					env.js_conn_close(conn);
					break;
				}
				
				case FRAME_HANDLE_OPEN:
				case FRAME_HANDLE_CLOSE:
					real.wland_on_frame(ptr + off, n);
					break;
				case FRAME_FEATURE: break;
				default: log(`session: frame type 0x${t.toString(16)} on a session link: skipped`);
			}
			off += n;
		}
		return 0;
	}
	
	
	function wellFormed(b) {
		const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
		let at = 0, blobs = 0, total = 0;
		const mimes = new Set();
		while (at < b.length) {
			if (b.length - at < 4) return false;
			const ml = dv.getUint32(at, true);
			if (ml === 0 || ml > MAX_MIME || b.length - at - 4 < ml + 4) return false;
			const mime = b.subarray(at + 4, at + 4 + ml);
			if (mime.includes(0)) return false;
			at += 4 + ml;
			const dl = dv.getUint32(at, true);
			at += 4;
			if (dl === 0xffffffff) {
				if (!blobs) return false;
			} else {
				if (b.length - at < dl) return false;
				total += dl;
				if (total > MAX_SELECTION || blobs === MAX_MIMES) return false;
				blobs++;
				at += dl;
			}
			mimes.add(dec.decode(mime));
			if (mimes.size > MAX_MIMES) return false;
		}
		return true;
	}
	const core = {
		memory: real.memory,
		
		wland_version: () => real.wland_version(),
		wland_alloc: (len) => real.wland_alloc(len),
		wland_free: (ptr, len) => real.wland_free(ptr, len),
		wland_swizzle: (...a) => real.wland_swizzle(...a),
		wland_decode_buffer: (ptr, len) => real.wland_decode_buffer(ptr, len),
		wland_commit_notice: (ptr, len) => real.wland_commit_notice(ptr, len),
		wland_default_keymap_ptr: () => real.wland_default_keymap_ptr(),
		wland_default_keymap_len: () => real.wland_default_keymap_len(),
		wland_on_frame: onFrame,
		
		wland_tick: () => 0,
		wland_note_buffer_size: () => 0,
		wland_commit_ack: (conn, serial) => {
			const f = new Uint8Array(9);
			const dv = new DataView(f.buffer);
			f[0] = FRAME_ACK;
			dv.setUint32(1, conn >>> 0, true);
			dv.setUint32(5, serial >>> 0, true);
			send(f);
			return 0;
		},
		
		wland_init: (scale, scale120, decorations, keymapFollows) => keymapFollows ? call(1, "iiuu", scale, scale120, decorations, 1) : call(1, "iiu", scale, scale120, decorations),
		wland_keyboard_locks: (l) => {
			locks = l & 3;
			return call(16, "u", l);
		},
		
		
		wland_set_keymap: (tp, tl, mp, ml) => {
			call(OP_SET_KEYMAP, "bb", tl ? mem(tp, tl).slice() : new Uint8Array(0), ml ? mem(mp, ml).slice() : new Uint8Array(0));
			return 1;
		},
		wland_text_input_preedit: (conn, ptr, len, begin, end) => call(OP_PREEDIT, "ubii", conn, mem(ptr, len).slice(), begin, end),
		wland_text_input_commit_string: (conn, ptr, len) => call(OP_COMMIT_STRING, "ub", conn, mem(ptr, len).slice()),
		
		
		wland_set_selection: (ptr, len) => {
			const b = len ? mem(ptr, len).slice() : new Uint8Array(0);
			if (len && !wellFormed(b)) return 0;
			call(OP_SET_SELECTION, "b", b);
			return 1;
		},
		
		
		
		wland_drag_begin: (ptr, len, actions) => {
			const mimes = mem(ptr, len).slice();
			const list = len ? dec.decode(mimes).split("\0") : [];
			if (!list.length || new Set(list).size > MAX_MIMES || list.some((m) => !m || enc.encode(m).length > MAX_MIME)) return 0;
			if (!(actions & 3)) return 0;
			call(OP_DRAG_BEGIN, "bu", mimes, actions);
			return 1;
		},
		wland_drag_data: (ptr, len) => {
			const b = len ? mem(ptr, len).slice() : new Uint8Array(0);
			if (len && !wellFormed(b)) return 0;
			call(OP_DRAG_DATA, "b", b);
			return 1;
		},
		
		
		wland_read_selection: (ptr, len, id, max) => {
			const mime = mem(ptr, len).slice();
			if (selection.conn === 0 || !selection.mimes.includes(dec.decode(mime))) return 0;
			call(OP_READ_SELECTION, "buu", mime, id, max);
			return 1;
		},
		
		wland_surface_role: getter("role"),
		wland_surface_scale: getter("scale"),
		wland_surface_view_w: getter("viewW"),
		wland_surface_view_h: getter("viewH"),
		wland_toplevel_state: getter("state"),
		wland_surface_root: getter("root"),
		wland_surface_parent: getter("parent"),
		wland_surface_z: getter("z"),
		wland_surface_abs_x: getter("x"),
		wland_surface_abs_y: getter("y"),
		wland_surface_place: (conn, surface) => {
			const r = record(conn, surface);
			new Int32Array(real.memory.buffer, placeAt, 3).set(r ? [
				r.x,
				r.y,
				r.z
			] : [
				0,
				0,
				0
			]);
			return placeAt;
		},
		wland_window_geometry: (conn, surface) => {
			const r = record(conn, surface);
			new Int32Array(real.memory.buffer, geometryAt, 4).set(r ? [
				r.gx,
				r.gy,
				r.gw,
				r.gh
			] : [
				0,
				0,
				0,
				0
			]);
			return geometryAt;
		},
		wland_take_positions_dirty: () => {
			const d = positionsDirty;
			positionsDirty = false;
			return d ? 1 : 0;
		},
		wland_keyboard_locks_state: () => locks,
		wland_selection_bridged: () => 1,
		
		
		wland_external_buffers: () => 0
	};
	for (const [name, [op, kinds]] of Object.entries(CALLS)) {
		if (name === "wland_keyboard_locks" || name === "wland_init") continue;
		core[name] = (...args) => call(op, kinds, ...args.slice(0, kinds.length));
	}
	
	
	
	
	const pointerIn = new Set();
	const enter = core.wland_pointer_enter, leave = core.wland_pointer_leave;
	core.wland_pointer_enter = (conn, ...rest) => {
		pointerIn.add(conn >>> 0);
		return enter(conn, ...rest);
	};
	core.wland_pointer_leave = (conn, ...rest) => {
		const r = leave(conn, ...rest);
		if (pointerIn.delete(conn >>> 0)) env.js_cursor_shape(conn, 0);
		return r;
	};
	return core;
}
