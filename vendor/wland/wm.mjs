
















































import { ROLE_DND_ICON, ROLE_POPUP, ROLE_TOPLEVEL } from "./engine.mjs";
const EDGE_CURSORS = {
	1: "n-resize",
	2: "s-resize",
	4: "w-resize",
	8: "e-resize",
	5: "nw-resize",
	9: "ne-resize",
	6: "sw-resize",
	10: "se-resize"
};
const now = () => performance.now() >>> 0;
const pressOf = (ev) => ({
	pointerId: ev.pointerId,
	pointerType: ev.pointerType || "mouse",
	clientX: ev.clientX,
	clientY: ev.clientY,
	button: ev.button,
	buttons: ev.buttons
});
const keyOf = (conn, surface) => `c${conn}s${surface}`;


const PLACE_PREFIX = "wland.win:";
function store() {
	try {
		return typeof sessionStorage === "undefined" ? null : sessionStorage;
	} catch {
		return null;
	}
}
function loadPlace(key) {
	try {
		const v = JSON.parse(store()?.getItem(key) ?? "null");
		return v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) ? v : null;
	} catch {
		return null;
	}
}
function savePlace(key, place) {
	try {
		store()?.setItem(key, JSON.stringify(place));
	} catch {}
}

function dropPlaces(drop) {
	try {
		const st = store();
		if (!st) return;
		const keys = [];
		for (let i = 0; i < st.length; i++) {
			const k = st.key(i);
			if (k && k.startsWith(PLACE_PREFIX) && drop(k)) keys.push(k);
		}
		for (const k of keys) st.removeItem(k);
	} catch {}
}
export function createWindowManager(options) {
	const { engine, view, input, container } = options;
	const log = options.log || (() => {});
	
	const sc = options.shortcuts;
	const keysOn = typeof sc === "object" && sc ? sc.keys !== false : sc !== false;
	const altDragOn = typeof sc === "object" && sc ? sc.drag !== false : true;
	const positionsOn = options.positions !== false;
	
	
	
	const told = new Map();
	let lastPointer = {
		x: 0,
		y: 0
	};
	let grab = null;
	let dnd = null;
	const popups = new Map();
	const restore = new Map();
	
	const states = new Map();
	
	
	
	const browserFs = {
		wanted: false,
		requested: false,
		ours: false
	};
	const swallowed = new Set();
	
	
	
	
	
	
	const held = new Map();
	
	const listening = [];
	const on = (type, fn, opts) => {
		document.addEventListener(type, fn, opts);
		listening.push([
			type,
			fn,
			opts
		]);
	};
	
	const onBlur = () => held.clear();
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("blur", onBlur);
	
	
	
	function tellPosition(conn, surface) {
		if (!positionsOn) return;
		const win = view.window(conn, surface);
		if (!win) return;
		const x = parseFloat(win.element.style.left), y = parseFloat(win.element.style.top);
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		const at = `${Math.round(x)},${Math.round(y)}`;
		if (told.get(win.key) === at) return;
		told.set(win.key, at);
		engine.setWindowPosition(conn, surface, x, y);
	}
	
	
	
	let sid = null;
	const checked = new WeakSet();
	let persistTimer;
	const placeKey = (conn, surface) => `${PLACE_PREFIX}${sid}:${conn}:${surface}`;
	
	
	function persist() {
		if (!sid) return;
		for (const w of view.windows()) {
			const pos = restore.get(w.key) ?? {
				left: w.element.style.left,
				top: w.element.style.top
			};
			const x = parseFloat(pos.left), y = parseFloat(pos.top);
			if (Number.isFinite(x) && Number.isFinite(y)) {
				savePlace(placeKey(w.conn, w.surface), {
					x,
					y,
					z: Number(w.element.style.zIndex) || 0
				});
			}
		}
	}
	
	function persistSoon() {
		if (!sid || persistTimer !== undefined) return;
		persistTimer = setTimeout(() => {
			persistTimer = undefined;
			persist();
		}, 0);
	}
	
	
	
	function placeSaved(w) {
		if (checked.has(w.element)) return;
		checked.add(w.element);
		const saved = loadPlace(placeKey(w.conn, w.surface));
		if (!saved) return;
		const pos = {
			left: `${saved.x}px`,
			top: `${saved.y}px`
		};
		if (restore.has(w.key)) restore.set(w.key, pos);
		else {
			w.element.style.left = pos.left;
			w.element.style.top = pos.top;
			tellPosition(w.conn, w.surface);
		}
	}
	
	
	function synced() {
		sid = engine.session?.()?.id ?? null;
		
		told.clear();
		for (const w of view.windows()) tellPosition(w.conn, w.surface);
		if (!sid) return;
		const current = `${PLACE_PREFIX}${sid}:`;
		dropPlaces((k) => !k.startsWith(current));
		const stack = [];
		for (const w of view.windows()) {
			placeSaved(w);
			const saved = loadPlace(placeKey(w.conn, w.surface));
			if (saved) stack.push({
				w,
				z: saved.z
			});
		}
		if (stack.length) {
			stack.sort((a, b) => a.z - b.z);
			for (const { w } of stack) view.raise(w.conn, w.surface);
			const top = [...stack].reverse().find(({ w }) => !w.minimized);
			if (top && input.autoFocus) input.focus(top.w.conn, top.w.surface);
		}
		persist();
	}
	const onPageHide = () => persist();
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pagehide", onPageHide);
	
	
	
	
	
	
	
	
	
	
	
	
	
	function beginGrab(ev) {
		const { conn, surface } = ev, mode = ev.type, edges = ev.type === "resize" ? ev.edges : 0;
		const win = view.window(conn, surface);
		if (!win || grab || dnd) return;
		const pointer = grabPointer(conn, surface), h = held.get(pointer);
		if (!h) {
			log(`${mode} for c${conn}s${surface} after the release — ignored`);
			return;
		}
		if (options.interactive?.(ev, h.press)) return;
		const el = win.element;
		const g = {
			el,
			conn,
			surface,
			mode,
			edges,
			pointer,
			startX: h.x,
			startY: h.y,
			startL: el.offsetLeft,
			startT: el.offsetTop,
			startW: el.offsetWidth,
			startH: el.offsetHeight,
			lastW: el.offsetWidth,
			lastH: el.offsetHeight,
			queued: false,
			hold: input.grab(pointer, { onEnd: () => {
				if (grab === g) endGrab(g);
			} })
		};
		if (!g.hold.active) return;
		
		
		if (!g.hold.touch) engine.pointerLeave(conn);
		grab = g;
		view.raise(conn, surface);
		document.body.style.cursor = mode === "move" ? "grabbing" : EDGE_CURSORS[edges] || "default";
	}
	function grabMove(ev) {
		const g = grab;
		const dx = ev.clientX - g.startX, dy = ev.clientY - g.startY;
		if (g.mode === "move") {
			g.el.style.left = `${g.startL + dx}px`;
			g.el.style.top = `${Math.max(0, g.startT + dy)}px`;
			tellPosition(g.conn, g.surface);
			return;
		}
		
		
		
		let w = g.startW, h = g.startH;
		if (g.edges & 8) w += dx;
		if (g.edges & 4) {
			w -= dx;
			g.el.style.left = `${g.startL + dx}px`;
		}
		if (g.edges & 2) h += dy;
		if (g.edges & 1) {
			h -= dy;
			g.el.style.top = `${Math.max(0, g.startT + dy)}px`;
		}
		if (g.edges & 5) tellPosition(g.conn, g.surface);
		g.lastW = Math.max(80, w);
		g.lastH = Math.max(60, h);
		if (!g.queued) {
			g.queued = true;
			requestAnimationFrame(() => {
				g.queued = false;
				if (grab === g) engine.requestResize(g.conn, g.surface, g.lastW, g.lastH);
			});
		}
	}
	
	
	function endGrab(g) {
		grab = null;
		document.body.style.cursor = "";
		if (g.mode === "resize") engine.requestResize(g.conn, g.surface, g.lastW, g.lastH);
	}
	
	
	
	
	let alt = null;
	function altDrag(ev, win) {
		if (options.interactive?.({
			type: "alt-drag",
			conn: win.conn,
			surface: win.surface
		}, held.get(ev.pointerId)?.press ?? pressOf(ev))) {
			ev.preventDefault();
			return;
		}
		if (win.fullscreen) return;
		ev.preventDefault();
		ev.stopPropagation();
		view.raise(win.conn, win.surface);
		const el = win.element;
		const startX = ev.clientX, startY = ev.clientY;
		const startL = el.offsetLeft, startT = el.offsetTop;
		const id = ev.pointerId;
		const onMove = (mv) => {
			if (mv.pointerId !== id) return;
			
			const l = Math.min(Math.max(startL + mv.clientX - startX, 40 - el.offsetWidth), container.clientWidth - 40);
			const t = Math.min(Math.max(startT + mv.clientY - startY, 0), container.clientHeight - 24);
			el.style.left = `${l}px`;
			el.style.top = `${t}px`;
			tellPosition(win.conn, win.surface);
		};
		
		
		
		const hold = alt = input.grab(id, { onEnd() {
			if (alt === hold) alt = null;
			el.removeEventListener("pointermove", onMove);
			try {
				if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
			} catch {}
		} });
		if (!hold.active) return;
		el.setPointerCapture(id);
		el.addEventListener("pointermove", onMove);
	}
	
	function stateOf(conn, surface) {
		const key = keyOf(conn, surface);
		let st = states.get(key);
		if (!st) states.set(key, st = {
			conn,
			surface,
			maximized: false,
			fullscreen: false,
			minimized: false
		});
		return st;
	}
	function place(conn, surface) {
		const st = stateOf(conn, surface);
		if (st.maximized || st.fullscreen) snap(conn, surface);
		else unsnap(conn, surface);
	}
	function snap(conn, surface) {
		const win = view.window(conn, surface);
		if (!win) return;
		const st = win.element.style;
		if (st.left === "0px" && st.top === "0px") return;
		if (!restore.has(win.key)) restore.set(win.key, {
			left: st.left,
			top: st.top
		});
		st.left = "0px";
		st.top = "0px";
		tellPosition(conn, surface);
	}
	function unsnap(conn, surface) {
		const win = view.window(conn, surface);
		if (!win) return;
		const pos = restore.get(win.key);
		restore.delete(win.key);
		if (pos) {
			win.element.style.left = pos.left;
			win.element.style.top = pos.top;
		}
		tellPosition(conn, surface);
	}
	
	
	
	
	const showingFullscreen = () => [...states.values()].some((s) => s.fullscreen && !s.minimized);
	function requestBrowserFs() {
		if (!options.browserFullscreen || document.fullscreenElement === container) return;
		if (typeof container.requestFullscreen !== "function") return;
		browserFs.wanted = true;
		if (browserFs.requested) return;
		const act = navigator.userActivation;
		if (act && !act.isActive) return;
		let p;
		browserFs.requested = true;
		try {
			p = container.requestFullscreen();
		} catch {
			browserFs.requested = false;
			return;
		}
		if (p && typeof p.catch === "function") {
			p.catch(() => {
				browserFs.requested = false;
							});
		}
	}
	function syncBrowserFs() {
		if (!options.browserFullscreen) return;
		if (showingFullscreen()) return requestBrowserFs();
		browserFs.wanted = false;
		if (browserFs.ours && document.fullscreenElement === container) {
			browserFs.ours = false;
			document.exitFullscreen().catch(() => {});
		}
	}
	if (options.browserFullscreen) {
		on("fullscreenerror", () => {
			browserFs.requested = false;
		});
		on("fullscreenchange", () => {
			if (document.fullscreenElement === container) {
				if (!browserFs.requested) return;
				browserFs.requested = false;
				browserFs.ours = true;
				browserFs.wanted = false;
				
				if (!showingFullscreen()) syncBrowserFs();
				return;
			}
			if (!browserFs.ours) return;
			
			browserFs.ours = false;
			for (const s of states.values()) if (s.fullscreen) engine.setFullscreen(s.conn, s.surface, false);
		});
	}
	
	const BINDINGS = {
		F11: (s) => engine.setFullscreen(s.conn, s.surface, !s.fullscreen),
		F10: (s) => engine.setMaximized(s.conn, s.surface, !s.maximized),
		F9: (s) => engine.setMinimized(s.conn, s.surface, true)
	};
	function focusedWindow() {
		for (const w of view.windows()) if (!w.minimized && input.focused(w.conn, w.surface)) return w;
		return null;
	}
	
	
	
	
	function grabPointer(conn, surface) {
		let best = -1, rank = 0;
		for (const [id, h] of held) {
			const r = h.conn !== conn ? 1 : h.root === surface ? 3 : 2;
			if (r >= rank) {
				best = id;
				rank = r;
			}
		}
		return best;
	}
	const ours = (ev) => {
		const p = grab ? grab.pointer : dnd ? dnd.pointer : null;
		return p !== null && ev.pointerId === p;
	};
	
	
	
	
	
	
	function dndEnd(d, reason, ev) {
		if (dnd !== d) return;
		if (reason === "release" && ev?.type === "pointerup") {
			
			
			const t = dndTarget(ev.clientX, ev.clientY);
			engine.dragMotion(t.conn, t.surface, now(), t.x, t.y);
			engine.dragDrop();
		} else engine.dragCancel();
	}
	function placeIcon() {
		if (!dnd || !dnd.icon) return;
		const icon = view.canvas(dnd.conn, dnd.icon);
		if (icon) {
			icon.style.left = `${lastPointer.x + 4}px`;
			icon.style.top = `${lastPointer.y + 4}px`;
		}
	}
	function dndTarget(x, y) {
		return view.surfaceAt(x, y) || {
			conn: 0,
			surface: 0,
			x: 0,
			y: 0
		};
	}
	function dndMove(ev) {
		placeIcon();
		const d = dnd;
		d.last = dndTarget(ev.clientX, ev.clientY);
		if (!d.queued) {
			d.queued = true;
			requestAnimationFrame(() => {
				d.queued = false;
				const t = d.last;
				if (dnd === d) engine.dragMotion(t.conn, t.surface, now(), t.x, t.y);
			});
		}
	}
	
	
	
	
	
	on("pointermove", (ev) => {
		const h = held.get(ev.pointerId);
		if (ev.buttons === 0) held.delete(ev.pointerId);
		else if (h) {
			h.x = ev.clientX;
			h.y = ev.clientY;
		}
		if ((grab || dnd) && !ours(ev)) return;
		lastPointer = {
			x: ev.clientX,
			y: ev.clientY
		};
		if (dnd) dndMove(ev);
		else if (grab) grabMove(ev);
	}, true);
	on("pointercancel", (ev) => {
		held.delete(ev.pointerId);
	}, true);
	on("pointerup", (ev) => {
		held.delete(ev.pointerId);
		persistSoon();
	}, true);
	on("pointerdown", (ev) => {
		
		
		if (!grab && !dnd) lastPointer = {
			x: ev.clientX,
			y: ev.clientY
		};
		const pressed = view.surfaceOf(ev.target);
		held.delete(ev.pointerId);
		held.set(ev.pointerId, {
			press: pressOf(ev),
			conn: pressed?.conn ?? 0,
			root: pressed?.root ?? 0,
			x: ev.clientX,
			y: ev.clientY
		});
		
		
		
		for (const [key, p] of popups) {
			const canvas = view.canvas(p.conn, p.surface);
			if (!canvas || !canvas.isConnected) {
				popups.delete(key);
				continue;
			}
			if (!pressed || pressed.conn !== p.conn || pressed.surface !== p.surface) {
				log(`popup dismiss → ${key}`);
				popups.delete(key);
				engine.popupDismiss(p.conn, p.surface);
			}
		}
		if (altDragOn && ev.altKey && !grab && !dnd && !alt) {
			const s = view.surfaceOf(ev.target);
			const win = s && view.window(s.conn, s.root);
			if (win) altDrag(ev, win);
		}
		
		if (browserFs.wanted && container.contains(ev.target)) requestBrowserFs();
	}, true);
	on("keydown", (ev) => {
		if (dnd && ev.key === "Escape") {
			engine.dragCancel();
			ev.preventDefault();
			ev.stopPropagation();
			return;
		}
		
		
		const bind = keysOn && ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey ? BINDINGS[ev.code] : undefined;
		const win = bind && focusedWindow();
		if (!bind || !win) return;
		ev.preventDefault();
		ev.stopPropagation();
		swallowed.add(ev.code);
		if (!ev.repeat) bind(stateOf(win.conn, win.surface));
	}, true);
	on("keyup", (ev) => {
		if (!swallowed.delete(ev.code)) return;
		ev.preventDefault();
		ev.stopPropagation();
	}, true);
	function handle(ev) {
		switch (ev.type) {
			case "move":
			case "resize":
				beginGrab(ev);
				break;
			case "maximize":
				stateOf(ev.conn, ev.surface).maximized = ev.maximized;
				place(ev.conn, ev.surface);
				persistSoon();
				break;
			case "fullscreen": {
				const st = stateOf(ev.conn, ev.surface);
				st.fullscreen = ev.fullscreen;
				place(ev.conn, ev.surface);
				
				
				if (ev.fullscreen && !st.minimized && view.window(ev.conn, ev.surface)) {
					view.raise(ev.conn, ev.surface);
					if (input.autoFocus) input.focus(ev.conn, ev.surface);
				}
				if (grab && grab.conn === ev.conn && grab.surface === ev.surface) cancelGrab();
				syncBrowserFs();
				persistSoon();
				break;
			}
			case "minimize": {
				stateOf(ev.conn, ev.surface).minimized = ev.minimized;
				if (ev.minimized) {
					
					if (grab && grab.conn === ev.conn && grab.surface === ev.surface) cancelGrab();
					for (const [key, p] of popups) if (p.conn === ev.conn) popups.delete(key);
				} else {
					view.raise(ev.conn, ev.surface);
					if (input.autoFocus) input.focus(ev.conn, ev.surface);
				}
				syncBrowserFs();
				persistSoon();
				break;
			}
			case "commit":
				
				
				if (ev.role === ROLE_TOPLEVEL) {
					if (sid) {
						const w = view.window(ev.conn, ev.surface);
						if (w) placeSaved(w);
					}
					const st = stateOf(ev.conn, ev.surface);
					const was = st.fullscreen;
					st.maximized = ev.maximized;
					st.fullscreen = ev.fullscreen;
					st.minimized = ev.minimized;
					if (ev.maximized || ev.fullscreen) snap(ev.conn, ev.surface);
					if (ev.fullscreen && !was) {
						view.raise(ev.conn, ev.surface);
						syncBrowserFs();
					}
					tellPosition(ev.conn, ev.surface);
				} else if (ev.role === ROLE_POPUP) popups.set(keyOf(ev.conn, ev.surface), {
					conn: ev.conn,
					surface: ev.surface
				});
				else if (ev.role === ROLE_DND_ICON) placeIcon();
				break;
			case "surface":
				if (ev.role === ROLE_DND_ICON) placeIcon();
				else if (ev.role !== ROLE_POPUP) popups.delete(keyOf(ev.conn, ev.surface));
				
				
				if (ev.role !== ROLE_TOPLEVEL) told.delete(keyOf(ev.conn, ev.surface));
				if (ev.role !== ROLE_TOPLEVEL && states.delete(keyOf(ev.conn, ev.surface))) syncBrowserFs();
				break;
			case "destroy":
				
				if (sid && engine.session()) dropPlaces((k) => k === placeKey(ev.conn, ev.surface));
				popups.delete(keyOf(ev.conn, ev.surface));
				restore.delete(keyOf(ev.conn, ev.surface));
				told.delete(keyOf(ev.conn, ev.surface));
				if (states.delete(keyOf(ev.conn, ev.surface))) syncBrowserFs();
				break;
			case "disconnect":
				if (sid && engine.session()) dropPlaces((k) => k.startsWith(`${PLACE_PREFIX}${sid}:${ev.conn}:`));
				for (const [key, p] of popups) if (p.conn === ev.conn) popups.delete(key);
				for (const key of restore.keys()) if (key.startsWith(`c${ev.conn}s`)) restore.delete(key);
				for (const key of told.keys()) if (key.startsWith(`c${ev.conn}s`)) told.delete(key);
				for (const [key, s] of states) if (s.conn === ev.conn) states.delete(key);
				syncBrowserFs();
				if (grab && grab.conn === ev.conn) cancelGrab();
				break;
			case "drag-start":
				
				
				if (!held.size && !dnd && !grab) {
					engine.dragCancel();
					break;
				}
				if (dnd || grab) break;
				{
					const d = {
						conn: ev.conn,
						icon: ev.icon,
						queued: false,
						last: null,
						pointer: grabPointer(ev.conn)
					};
					d.hold = input.grab(d.pointer, { onEnd: (reason, pev) => dndEnd(d, reason, pev) });
					if (!d.hold.active) {
						engine.dragCancel();
						break;
					}
					engine.pointerLeave(ev.conn);
					dnd = d;
				}
				placeIcon();
				document.body.style.cursor = "grabbing";
				break;
			case "drag-end": {
				const d = dnd;
				dnd = null;
				d?.hold?.end();
				document.body.style.cursor = "";
				break;
			}
			case "synced":
				synced();
				break;
			case "open":
				told.clear();
				break;
			case "close":
				sid = null;
				told.clear();
				break;
		}
	}
	
	
	function cancelGrab() {
		const g = grab;
		grab = null;
		document.body.style.cursor = "";
		g?.hold.end();
	}
	return {
		handle,
		setFullscreen: (conn, surface, on) => engine.setFullscreen(conn, surface, on),
		setMaximized: (conn, surface, on) => engine.setMaximized(conn, surface, on),
		minimize: (conn, surface) => engine.setMinimized(conn, surface, true),
		restore: (conn, surface) => engine.setMinimized(conn, surface, false),
		
		
		
		dispose() {
			for (const [type, fn, opts] of listening.splice(0)) document.removeEventListener(type, fn, opts);
			if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
				window.removeEventListener("blur", onBlur);
				window.removeEventListener("pagehide", onPageHide);
			}
			sid = null;
			clearTimeout(persistTimer);
			persistTimer = undefined;
			held.clear();
			if (grab || dnd) document.body.style.cursor = "";
			const holds = [
				grab?.hold,
				dnd?.hold,
				alt
			];
			grab = null;
			dnd = null;
			for (const h of holds) h?.end();
			popups.clear();
			restore.clear();
			states.clear();
			told.clear();
			if (browserFs.ours && document.fullscreenElement === container) document.exitFullscreen().catch(() => {});
			browserFs.ours = browserFs.wanted = browserFs.requested = false;
		}
	};
}
