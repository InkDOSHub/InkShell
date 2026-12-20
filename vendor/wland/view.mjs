















































import { ROLE_CURSOR, ROLE_DND_ICON, ROLE_NONE, ROLE_POPUP, ROLE_SUBSURFACE, ROLE_TOPLEVEL, stackOrder } from "./engine.mjs";
import { make2DPresenter, makeGLPresenter, probeWebGL } from "./present.mjs";
const keyOf = (conn, surface) => `c${conn}s${surface}`;

const CURSOR_MAX = 128;

const CONTAINER_STYLE = {
	touchAction: "none",
	userSelect: "none",
	webkitUserSelect: "none",
	webkitTouchCallout: "none",
	isolation: "isolate"
};


function imageSetFn() {
	const css = globalThis.CSS;
	if (!css || typeof css.supports !== "function") return "";
	for (const fn of ["image-set", "-webkit-image-set"]) {
		if (css.supports("cursor", `${fn}(url("data:,") 1x) 0 0, default`)) return fn;
	}
	return "";
}
export function createView(options) {
	const { container } = options;
	if (!container) throw new Error("createView: options.container is required");
	const log = options.log || (() => {});
	const onWindowsChange = options.onWindowsChange || (() => {});
	const mode = options.webgl || "auto";
	const manageDisplay = options.manageDisplay !== false;
	
	
	let useGL = mode === "always" || mode === "auto" && probeWebGL(log);
	const surfaces = new Map();
	const byCanvas = new WeakMap();
	const windows = new Map();
	const titles = new Map();
	const appIds = new Map();
	const limits = new Map();
	const decorated = new Set();
	const acked = new Map();
	const cursors = new Map();
	const imageSet = imageSetFn();
	let overlay = null;
	const pointer = {
		x: 0,
		y: 0
	};
	const track = (ev) => {
		pointer.x = ev.clientX;
		pointer.y = ev.clientY;
		if (overlay) moveOverlay();
	};
	document.addEventListener("pointermove", track, {
		capture: true,
		passive: true
	});
	document.addEventListener("pointerdown", track, {
		capture: true,
		passive: true
	});
	
	
	
	let lockedConn = -1;
	const lockChange = () => {
		const el = document.pointerLockElement;
		const s = el ? byCanvas.get(el) : undefined;
		const conn = s ? s.conn : -1;
		if (conn === lockedConn) return;
		const was = lockedConn;
		lockedConn = conn;
		if (was >= 0) showCursor(was);
		if (conn >= 0) showCursor(conn);
	};
	document.addEventListener("pointerlockchange", lockChange);
	const stats = {
		webgl: 0,
		canvas2d: 0
	};
	let zTop = 100;
	let placed = 0;
	let seq = 0;
	
	const cstyle = container.style;
	const savedStyle = {};
	for (const [k, v] of Object.entries(CONTAINER_STYLE)) {
		savedStyle[k] = cstyle[k] ?? "";
		cstyle[k] = v;
	}
	function raiseWindow(win) {
		win.element.style.zIndex = String(++zTop);
	}
	
	
	const mount = options.mount || ((win) => {
		const el = win.element;
		el.style.left = `${24 + placed % 8 * 40}px`;
		el.style.top = `${48 + placed % 6 * 36}px`;
		placed++;
		raiseWindow(win);
		el.addEventListener("pointerdown", () => raiseWindow(win), true);
		container.appendChild(el);
	});
	const unmount = options.unmount || ((win) => win.element.remove());
	function windowFor(conn, root) {
		const key = keyOf(conn, root);
		let win = windows.get(key);
		if (!win) {
			const element = document.createElement("div");
			element.className = "wland-window";
			element.dataset.wlandWindow = key;
			element.style.position = "absolute";
			element.style.overflow = "visible";
			
			
			
			element.style.pointerEvents = "none";
			const origin = document.createElement("div");
			origin.style.position = "absolute";
			origin.style.left = "0px";
			origin.style.top = "0px";
			element.appendChild(origin);
			const cursor = cursors.get(conn);
			if (cursor) element.style.cursor = cursor.css;
			win = {
				key,
				conn,
				surface: root,
				element,
				origin,
				g: {
					x: 0,
					y: 0,
					w: 0,
					h: 0
				},
				maximized: false,
				fullscreen: false,
				minimized: false
			};
			windows.set(key, win);
			mount(publicWindow(win));
			onWindowsChange();
		}
		return win;
	}
	function dropWindow(key) {
		const win = windows.get(key);
		if (!win) return;
		windows.delete(key);
		unmount(publicWindow(win));
	}
	function recordFor(conn, surface) {
		const key = keyOf(conn, surface);
		let s = surfaces.get(key);
		if (!s) {
			s = {
				key,
				conn,
				surface,
				role: ROLE_NONE,
				root: surface,
				parent: 0,
				z: 0,
				seq: seq++,
				canvas: newCanvas(key),
				presenter: null,
				force2d: false,
				focusable: false,
				region: null,
				hit: null,
				frames: 0,
				lw: 0,
				lh: 0,
				url: "",
				urlFrame: 0
			};
			surfaces.set(key, s);
			byCanvas.set(s.canvas, s);
		}
		return s;
	}
	function newCanvas(key) {
		const canvas = document.createElement("canvas");
		canvas.dataset.wland = key;
		canvas.style.display = "none";
		canvas.style.outline = "none";
		return canvas;
	}
	function dropSurface(s) {
		if (overlay && overlay.s === s) overlay = null;
		try {
			if (s.presenter) s.presenter.dispose();
		} catch {}
		s.canvas.remove();
		if (s.hit) s.hit.remove();
		surfaces.delete(s.key);
		dropWindow(s.key);
		forgetToplevel(s.key);
	}
	function forgetToplevel(key) {
		titles.delete(key);
		appIds.delete(key);
		limits.delete(key);
		decorated.delete(key);
		acked.delete(key);
	}
	
	
	function layoutIcon(s) {
		const st = s.canvas.style;
		if (s.canvas.parentElement !== container) container.appendChild(s.canvas);
		st.display = "block";
		st.position = "fixed";
		st.pointerEvents = "none";
		st.zIndex = "30";
	}
	
	
	
	
	
	function box(win, ev) {
		const g = ev.geometry;
		const known = g.width > 0 && g.height > 0;
		if (!known && ev.role !== ROLE_TOPLEVEL) return;
		win.g = known ? {
			x: g.x,
			y: g.y,
			w: g.width,
			h: g.height
		} : {
			x: 0,
			y: 0,
			w: ev.logicalWidth,
			h: ev.logicalHeight
		};
		applyBox(win);
	}
	
	
	
	function applyBox(win) {
		const st = win.element.style, ost = win.origin.style, { x, y, w, h } = win.g;
		const fs = win.fullscreen;
		const set = (style, k, v) => {
			if (style[k] !== v) style[k] = v;
		};
		set(st, "width", fs ? "100%" : `${w}px`);
		set(st, "height", fs ? "100%" : `${h}px`);
		set(st, "background", fs ? "#000" : "");
		set(st, "overflow", fs ? "hidden" : "visible");
		set(st, "pointerEvents", fs ? "auto" : "none");
		set(ost, "left", fs ? `calc(50% - ${w / 2 + x}px)` : `${-x}px`);
		set(ost, "top", fs ? `calc(50% - ${h / 2 + y}px)` : `${-y}px`);
		if (fs) win.element.dataset.wlandFullscreen = "";
		else delete win.element.dataset.wlandFullscreen;
	}
	
	
	function setStates(win, maximized, fullscreen, minimized) {
		if (win.maximized === maximized && win.fullscreen === fullscreen && win.minimized === minimized) return;
		if (win.minimized !== minimized && manageDisplay) win.element.style.display = minimized ? "none" : "";
		win.maximized = maximized;
		win.fullscreen = fullscreen;
		win.minimized = minimized;
		applyBox(win);
		onWindowsChange();
	}
	
	
	
	
	
	function layout(s, ev) {
		const { canvas } = s;
		const st = canvas.style;
		const cssW = `${ev.logicalWidth}px`, cssH = `${ev.logicalHeight}px`;
		if (st.width !== cssW) st.width = cssW;
		if (st.height !== cssH) st.height = cssH;
		if (canvas.width !== ev.width) canvas.width = ev.width;
		if (canvas.height !== ev.height) canvas.height = ev.height;
		switch (ev.role) {
			case ROLE_TOPLEVEL: {
				const win = windowFor(s.conn, s.root);
				if (canvas.parentElement !== win.origin) win.origin.appendChild(canvas);
				st.display = "block";
				st.position = "absolute";
				st.left = "0px";
				st.top = "0px";
				if (manageDisplay) win.element.style.display = win.minimized ? "none" : "";
				box(win, ev);
				if (!s.focusable) {
					s.focusable = true;
					canvas.tabIndex = 0;
					return true;
				}
				break;
			}
			case ROLE_SUBSURFACE:
			case ROLE_POPUP: {
				
				const win = windowFor(s.conn, s.root);
				if (canvas.parentElement !== win.origin) win.origin.appendChild(canvas);
				st.display = "block";
				st.position = "absolute";
				st.left = `${ev.x}px`;
				st.top = `${ev.y}px`;
				box(win, ev);
				break;
			}
			case ROLE_DND_ICON:
				layoutIcon(s);
				break;
			default:
 
			
			if (!overlay || overlay.s !== s) st.display = "none";
		}
		return false;
	}
	
	
	
	
	
	
	
	function applyRegion(s) {
		const { canvas } = s;
		const takesInput = s.role === ROLE_TOPLEVEL || s.role === ROLE_SUBSURFACE || s.role === ROLE_POPUP;
		const own = takesInput && !s.region ? "auto" : "none";
		if (canvas.style.pointerEvents !== own) canvas.style.pointerEvents = own;
		if (!s.region || !takesInput) {
			if (s.hit) {
				s.hit.remove();
				byCanvas.delete(s.hit);
				s.hit = null;
			}
			return;
		}
		let hit = s.hit;
		if (!hit) {
			hit = document.createElement("div");
			hit.dataset.wlandHit = s.key;
			hit.style.position = "absolute";
			hit.style.pointerEvents = "auto";
			s.hit = hit;
			byCanvas.set(hit, s);
		}
		if (canvas.parentElement && hit.previousSibling !== canvas) canvas.after(hit);
		const cs = canvas.style, hs = hit.style;
		const w = parseFloat(cs.width) || 0, h = parseFloat(cs.height) || 0;
		const clip = regionPath(s.region, w, h);
		const display = cs.display === "none" || !clip ? "none" : "block";
		for (const [k, v] of [
			["left", cs.left],
			["top", cs.top],
			["width", cs.width],
			["height", cs.height],
			["zIndex", cs.zIndex],
			["display", display],
			["clipPath", clip || ""]
		]) {
			if (hs[k] !== v) hs[k] = v;
		}
	}
	
	
	
	
	function restack(conn, root) {
		const win = windows.get(keyOf(conn, root));
		if (!win) return;
		const members = [];
		for (const s of surfaces.values()) {
			if (s.conn !== conn || s.root !== root || s.canvas.parentElement !== win.origin) continue;
			if (s.role === ROLE_TOPLEVEL || s.role === ROLE_SUBSURFACE || s.role === ROLE_POPUP) members.push(s);
		}
		stackOrder(members, root).forEach((s, i) => {
			const z = s.surface === root && i === 0 ? "" : String(i);
			if (s.canvas.style.zIndex === z) return;
			s.canvas.style.zIndex = z;
			if (s.hit) s.hit.style.zIndex = z;
		});
	}
	
	function setCursorCss(conn, css) {
		const c = cursors.get(conn);
		if (c) c.css = css;
		for (const win of windows.values()) {
			if (win.conn === conn && win.element.style.cursor !== css) win.element.style.cursor = css;
		}
	}
	
	
	
	
	
	
	
	
	
	function cursorCss(s, c) {
		const { canvas, lw, lh } = s;
		if (!(lw > 0 && lh > 0) || lw > CURSOR_MAX || lh > CURSOR_MAX) return null;
		if (c.hx < 0 || c.hy < 0 || c.hx >= lw || c.hy >= lh) return null;
		const sx = canvas.width / lw, sy = canvas.height / lh;
		if (Math.abs(sx - sy) > .01 || !imageSet && sx !== 1) return null;
		if (s.urlFrame !== s.frames) {
			try {
				s.url = canvas.toDataURL("image/png");
			} catch {
				return null;
			}
			s.urlFrame = s.frames;
		}
		const image = imageSet ? `${imageSet}(url("${s.url}") ${+sx.toFixed(4)}x)` : `url("${s.url}")`;
		const entry = `${image} ${c.hx} ${c.hy}`;
		if (entry !== c.image) {
			c.prev = c.image;
			c.image = entry;
		}
		return c.prev ? `${entry}, ${c.prev}, default` : `${entry}, default`;
	}
	
	
	
	function showCursor(conn) {
		const c = cursors.get(conn);
		const s = c && c.surface ? surfaces.get(keyOf(conn, c.surface)) : undefined;
		if (!c || !s || !s.frames) return;
		const css = conn === lockedConn ? null : cursorCss(s, c);
		if (css !== null) {
			dropOverlay(conn);
			setCursorCss(conn, css);
			return;
		}
		c.image = c.prev = "";
		setCursorCss(conn, "none");
		if (overlay && overlay.s !== s) overlay.s.canvas.style.display = "none";
		overlay = {
			s,
			hx: c.hx,
			hy: c.hy
		};
		const st = s.canvas.style;
		if (s.canvas.parentElement !== container) container.appendChild(s.canvas);
		st.position = "fixed";
		st.pointerEvents = "none";
		st.zIndex = "2147483647";
		st.display = "block";
		moveOverlay();
	}
	function moveOverlay() {
		const { s, hx, hy } = overlay;
		s.canvas.style.left = `${pointer.x - hx}px`;
		s.canvas.style.top = `${pointer.y - hy}px`;
	}
	function dropOverlay(conn) {
		if (!overlay || overlay.s.conn !== conn) return;
		overlay.s.canvas.style.display = "none";
		overlay = null;
	}
	function presenterFor(s) {
		if (s.presenter) return s.presenter;
		
		
		
		let p = null;
		if (s.role === ROLE_TOPLEVEL && useGL && !s.force2d) {
			p = makeGLPresenter(s.canvas, log, () => downgrade(s));
			if (p) {
				stats.webgl++;
				log(`present: ${s.key} → ${p.kind}`);
			}
		}
		if (!p) {
			p = make2DPresenter(s.canvas);
			stats.canvas2d++;
		}
		s.presenter = p;
		return p;
	}
	
	
	
	function downgrade(s) {
		useGL = false;
		log(`webgl context lost on ${s.key} — falling back to 2d`);
		try {
			s.presenter?.dispose();
		} catch {}
		const fresh = s.canvas.cloneNode(false);
		s.canvas.replaceWith(fresh);
		byCanvas.delete(s.canvas);
		s.canvas = fresh;
		byCanvas.set(fresh, s);
		s.presenter = null;
		s.force2d = true;
	}
	function handle(ev) {
		switch (ev.type) {
			case "commit": {
				const s = recordFor(ev.conn, ev.surface);
				const listed = s.role === ROLE_TOPLEVEL;
				const parent = ev.parent ?? (ev.role === ROLE_TOPLEVEL ? 0 : ev.root), z = ev.z ?? 0;
				const parentEl = s.canvas.parentElement;
				const restacks = s.role !== ev.role || s.root !== ev.root || s.parent !== parent || s.z !== z;
				s.role = ev.role;
				s.root = ev.root;
				s.parent = parent;
				s.z = z;
				const mapped = layout(s, ev);
				if (restacks || s.canvas.parentElement !== parentEl) restack(ev.conn, ev.root);
				
				
				
				if (listed !== (ev.role === ROLE_TOPLEVEL)) onWindowsChange();
				
				
				const w = windows.get(keyOf(ev.conn, ev.root));
				if (w && (ev.role === ROLE_TOPLEVEL || ev.role === ROLE_SUBSURFACE || ev.role === ROLE_POPUP)) {
					setStates(w, ev.maximized, ev.fullscreen, ev.minimized);
				}
				presenterFor(s).present(ev);
				s.frames++;
				s.lw = ev.logicalWidth;
				s.lh = ev.logicalHeight;
				applyRegion(s);
				
				const cursor = cursors.get(ev.conn);
				if (cursor && cursor.surface === ev.surface) showCursor(ev.conn);
				
				
				
				if (mapped && options.focusOnMap !== false) s.canvas.focus({ preventScroll: true });
				break;
			}
			case "input-region": {
				
				const s = recordFor(ev.conn, ev.surface);
				s.region = ev.region;
				applyRegion(s);
				break;
			}
			case "surface": {
				
				
				
				const s = surfaces.get(keyOf(ev.conn, ev.surface));
				if (s) {
					const oldRoot = s.root;
					s.role = ev.role;
					s.root = ev.root;
					s.parent = ev.parent ?? (ev.role === ROLE_TOPLEVEL ? 0 : ev.root);
					s.z = ev.z ?? 0;
					if (ev.role === ROLE_DND_ICON) layoutIcon(s);
					else if ((ev.role === ROLE_CURSOR || ev.role === ROLE_NONE) && (!overlay || overlay.s !== s)) s.canvas.style.display = "none";
					applyRegion(s);
					restack(ev.conn, ev.root);
					if (oldRoot !== ev.root) restack(ev.conn, oldRoot);
				}
				
				
				
				const win = windows.get(keyOf(ev.conn, ev.surface));
				if (win && ev.role !== ROLE_TOPLEVEL) {
					setStates(win, false, false, false);
					if (manageDisplay) win.element.style.display = "none";
				}
				onWindowsChange();
				break;
			}
			case "destroy": {
				const key = keyOf(ev.conn, ev.surface);
				const s = surfaces.get(key);
				if (s) {
					dropSurface(s);
					restack(s.conn, s.root);
				} else {
					dropWindow(key);
					forgetToplevel(key);
				}
				onWindowsChange();
				break;
			}
			case "position": {
				
				
				
				const s = surfaces.get(keyOf(ev.conn, ev.surface));
				if (!s || s.role !== ROLE_SUBSURFACE && s.role !== ROLE_POPUP) break;
				s.canvas.style.left = `${ev.x}px`;
				s.canvas.style.top = `${ev.y}px`;
				applyRegion(s);
				if (ev.z !== undefined && ev.z !== s.z) {
					s.z = ev.z;
					restack(ev.conn, s.root);
				}
				break;
			}
			case "disconnect": {
				cursors.delete(ev.conn);
				for (const s of surfaces.values()) if (s.conn === ev.conn) dropSurface(s);
				for (const win of windows.values()) if (win.conn === ev.conn) dropWindow(win.key);
				for (const map of [
					titles,
					appIds,
					limits,
					decorated,
					acked
				]) for (const key of map.keys()) if (key.startsWith(`c${ev.conn}s`)) map.delete(key);
				onWindowsChange();
				break;
			}
			case "title":
				titles.set(keyOf(ev.conn, ev.surface), ev.title);
				onWindowsChange();
				break;
			case "app-id":
				appIds.set(keyOf(ev.conn, ev.surface), ev.appId);
				onWindowsChange();
				break;
			case "size-limits": {
				const key = keyOf(ev.conn, ev.surface);
				if (ev.minW || ev.minH || ev.maxW || ev.maxH) limits.set(key, {
					minW: ev.minW,
					minH: ev.minH,
					maxW: ev.maxW,
					maxH: ev.maxH
				});
				else limits.delete(key);
				onWindowsChange();
				break;
			}
			case "decoration":
				if (ev.decorated) decorated.add(keyOf(ev.conn, ev.surface));
				else decorated.delete(keyOf(ev.conn, ev.surface));
				onWindowsChange();
				break;
			case "acked":
				acked.set(keyOf(ev.conn, ev.surface), {
					serial: ev.serial,
					width: ev.width,
					height: ev.height
				});
				break;
			case "maximize":
			case "fullscreen":
			case "minimize": {
				const win = windows.get(keyOf(ev.conn, ev.surface));
				if (!win) break;
				setStates(win, ev.type === "maximize" ? ev.maximized : win.maximized, ev.type === "fullscreen" ? ev.fullscreen : win.fullscreen, ev.type === "minimize" ? ev.minimized : win.minimized);
				
				
				break;
			}
			case "cursor": {
				
				
				let c = cursors.get(ev.conn);
				if (!c) cursors.set(ev.conn, c = {
					css: "",
					surface: 0,
					hx: 0,
					hy: 0,
					image: "",
					prev: ""
				});
				c.surface = ev.surface;
				c.hx = ev.hotspotX;
				c.hy = ev.hotspotY;
				if (ev.surface) {
					showCursor(ev.conn);
					break;
				}
				c.image = c.prev = "";
				dropOverlay(ev.conn);
				setCursorCss(ev.conn, ev.cursor);
				break;
			}
		}
	}
	const publicWindow = (win) => ({
		key: win.key,
		conn: win.conn,
		surface: win.surface,
		element: win.element,
		title: titles.get(win.key) || win.key,
		appId: appIds.get(win.key) ?? "",
		decorated: decorated.has(win.key),
		minW: 0,
		minH: 0,
		maxW: 0,
		maxH: 0,
		...limits.get(win.key),
		maximized: win.maximized,
		fullscreen: win.fullscreen,
		minimized: win.minimized,
		acked: acked.get(win.key) ?? null
	});
	return {
		stats,
		get webgl() {
			return useGL;
		},
		handle,
		windows() {
			const out = [];
			for (const win of windows.values()) {
				const root = surfaces.get(win.key);
				if (root && root.role === ROLE_TOPLEVEL) out.push(publicWindow(win));
			}
			return out;
		},
		window(conn, surface) {
			const win = windows.get(keyOf(conn, surface));
			return win ? publicWindow(win) : undefined;
		},
		canvas(conn, surface) {
			const s = surfaces.get(keyOf(conn, surface));
			return s ? s.canvas : undefined;
		},
		surfaceOf(element) {
			const s = element ? byCanvas.get(element) : undefined;
			return s ? {
				conn: s.conn,
				surface: s.surface,
				root: s.root,
				role: s.role
			} : null;
		},
		hitTarget(conn, surface) {
			const s = surfaces.get(keyOf(conn, surface));
			return s ? s.hit || s.canvas : undefined;
		},
		surfaceAt(clientX, clientY) {
			
			
			const el = document.elementFromPoint(clientX, clientY);
			const s = el ? byCanvas.get(el) : undefined;
			if (!el || !s) return null;
			const r = el.getBoundingClientRect();
			return {
				conn: s.conn,
				surface: s.surface,
				x: clientX - r.left,
				y: clientY - r.top
			};
		},
		raise(conn, surface) {
			const win = windows.get(keyOf(conn, surface));
			if (win) raiseWindow(win);
		},
		readPixels(conn, surface) {
			const s = surfaces.get(keyOf(conn, surface));
			return s && s.presenter ? s.presenter.readback() : null;
		},
		
		dispose() {
			document.removeEventListener("pointermove", track, { capture: true });
			document.removeEventListener("pointerdown", track, { capture: true });
			document.removeEventListener("pointerlockchange", lockChange);
			cursors.clear();
			for (const s of [...surfaces.values()]) dropSurface(s);
			for (const key of [...windows.keys()]) dropWindow(key);
			titles.clear();
			appIds.clear();
			limits.clear();
			decorated.clear();
			acked.clear();
			for (const [k, v] of Object.entries(savedStyle)) cstyle[k] = v;
			onWindowsChange();
		}
	};
}

function regionPath(region, w, h) {
	let d = "";
	for (let i = 0; i + 3 < region.length; i += 4) {
		const x0 = Math.max(0, region[i]), y0 = Math.max(0, region[i + 1]);
		const x1 = Math.min(w, region[i] + region[i + 2]), y1 = Math.min(h, region[i + 1] + region[i + 3]);
		if (x1 > x0 && y1 > y0) d += `M${x0} ${y0}H${x1}V${y1}H${x0}Z`;
	}
	return d && `path('${d}')`;
}

export function watchOutput(engine, container, scale) {
	const positive = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
	if (scale != null && !positive(scale)) throw new RangeError(`wland output: scale ${scale} is not a positive number`);
	const state = {
		width: 0,
		height: 0,
		scale: 1,
		sizePinned: false,
		scalePinned: false
	};
	let stopped = false;
	const size = (width, height) => {
		state.width = Math.round(width);
		state.height = Math.round(height);
		engine.setOutput(state.width, state.height);
	};
	const follow = (force = false) => {
		const w = container.clientWidth, h = container.clientHeight;
		if (!state.sizePinned && w > 0 && h > 0 && (force || w !== state.width || h !== state.height)) size(w, h);
	};
	const resize = new ResizeObserver(() => follow());
	resize.observe(container);
	follow();
	const sendVisibility = () => engine.setSuspended(document.hidden);
	document.addEventListener("visibilitychange", sendVisibility);
	sendVisibility();
	const dpr = (v) => {
		state.scale = v;
		engine.setScale(v, v * 120);
	};
	
	
	let media = null;
	const disarm = () => {
		if (media) media.removeEventListener("change", watch);
		media = null;
	};
	function watch() {
		disarm();
		const v = window.devicePixelRatio || 1;
		dpr(v);
		media = matchMedia(`(resolution: ${v}dppx)`);
		media.addEventListener("change", watch, { once: true });
	}
	const pinScale = (v) => {
		if (stopped) return;
		if (v === null) {
			state.scalePinned = false;
			watch();
			return;
		}
		if (!positive(v)) throw new RangeError(`wland output: scale ${v} is not a positive number`);
		disarm();
		state.scalePinned = true;
		dpr(v);
	};
	if (scale != null) pinScale(scale);
	else watch();
	const stop = () => {
		stopped = true;
		resize.disconnect();
		document.removeEventListener("visibilitychange", sendVisibility);
		disarm();
	};
	return Object.assign(stop, {
		setSize(pin) {
			if (stopped) return;
			if (pin === null) {
				state.sizePinned = false;
				follow(true);
				return;
			}
			
			const px = (v) => positive(v) && Math.round(v) >= 1;
			if (!pin || !px(pin.width) || !px(pin.height)) {
				throw new RangeError(`wland output: size ${pin && `${pin.width} × ${pin.height}`} is not two finite sizes of at least 1 px`);
			}
			state.sizePinned = true;
			size(pin.width, pin.height);
		},
		setScale: pinScale,
		state: () => ({ ...state })
	});
}
