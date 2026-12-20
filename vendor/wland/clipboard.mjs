






































































































import { NO_SELECTION_BRIDGE, readSelectionText, setSelectionText, TEXT_MIMES } from "./engine.mjs";

const GESTURE_MS = 5e3;
export function createClipboardBridge(options) {
	const { engine, container } = options;
	const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
	const log = options.log || (() => {});
	const enc = new TextEncoder();
	let disposed = false;
	
	let wlText = null;
	let owed = null;
	let verify = null;
	let pageKnown = null;
	let pageOurs = false;
	let wlEmpty = !engine.selection().mimes.length;
	let seq = 0;
	let leaves = 0;
	let lastGesture = -Infinity;
	let refusedLogged = false;
	let taking = false;
	let inertLogged = false;
	
	function bridged() {
		const b = engine.selectionBridged();
		if (b === false && !inertLogged) {
			inertLogged = true;
			log(`clipboard: ${NO_SELECTION_BRIDGE}; the page clipboard is not bridged on this link (copy/paste chords are plain keys)`);
		}
		return b === true;
	}
	const clipboard = () => typeof navigator !== "undefined" ? navigator.clipboard : undefined;
	const desktopFocused = () => container.contains(document.activeElement);
	let inside = desktopFocused() && !document.hidden;
	function write(inGesture) {
		if (disposed || owed === null || !inside) return;
		if (!inGesture && performance.now() - lastGesture > GESTURE_MS) return;
		const cb = clipboard();
		if (!cb || typeof cb.writeText !== "function") return;
		const text = owed;
		let p;
		try {
			p = cb.writeText(text);
		} catch (e) {
			return refused(e);
		}
		Promise.resolve(p).then(() => {
			pageKnown = text;
			pageOurs = text !== "";
			if (owed === text) owed = null;
		}, refused);
	}
	function refused(e) {
		if (refusedLogged) return;
		refusedLogged = true;
		log(`clipboard: the browser refused a page clipboard write (${e?.name ?? e}); ` + "it is retried at the next key or click in the desktop, or Ctrl+C");
	}
	
	
	
	
	function look(text, gesture, other = false) {
		if (disposed) return;
		const seen = other ? null : text;
		if (verify) {
			const v = verify;
			verify = null;
			if (seen !== null && seen === v.ifPage) {
				owed = v.write;
				write(gesture);
				return;
			}
		}
		if (owed === "") {
			if (seen !== null && seen === pageKnown) {
				write(gesture);
				return;
			}
			owed = null;
		}
		if (other) {
			pageKnown = null;
			pageOurs = false;
			return;
		}
		if (!text) return;
		if (text === pageKnown) {
			
			
			
			
			if (owed === null && wlEmpty) take(text);
			return;
		}
		if (enc.encode(text).length > maxBytes) {
			log(`clipboard: the page clipboard's text is over ${maxBytes} bytes; not pasted`);
			return;
		}
		pageKnown = text;
		pageOurs = false;
		if (owed !== null) return;
		if (text === wlText) return;
		take(text);
	}
	
	function take(text) {
		taking = true;
		try {
			if (setSelectionText(engine, text)) {
				wlText = text;
				wlEmpty = false;
			}
		} finally {
			taking = false;
		}
	}
	
	
	function readGranted() {
		if (!bridged()) return;
		const cb = clipboard();
		const perms = typeof navigator !== "undefined" ? navigator.permissions : undefined;
		if (!cb || typeof cb.readText !== "function" || !perms || typeof perms.query !== "function") return;
		let q;
		try {
			q = perms.query({ name: "clipboard-read" });
		} catch {
			return;
		}
		Promise.resolve(q).then((st) => {
			if (st.state !== "granted" || disposed || !inside) return;
			return cb.readText().then((text) => {
				if (inside) look(text, false);
			});
		}).catch(() => {});
	}
	function enter() {
		if (inside) return;
		inside = true;
		readGranted();
	}
	function leave() {
		if (!inside) return;
		inside = false;
		leaves++;
		
		
		if (owed !== null) verify = {
			write: owed,
			ifPage: pageKnown
		};
		owed = null;
	}
	const onFocusIn = (ev) => {
		if (container.contains(ev.target)) enter();
		else leave();
	};
	
	
	
	
	
	
	const onFocusOut = () => {
		queueMicrotask(() => {
			if (!disposed && !desktopFocused()) leave();
		});
	};
	const onWindowBlur = () => leave();
	const onWindowFocus = () => {
		if (desktopFocused()) enter();
	};
	const onVisibility = () => {
		if (document.hidden) leave();
	};
	document.addEventListener("focusin", onFocusIn);
	document.addEventListener("focusout", onFocusOut);
	document.addEventListener("visibilitychange", onVisibility);
	window.addEventListener("blur", onWindowBlur);
	window.addEventListener("focus", onWindowFocus);
	
	
	function pasted(data) {
		if (!data) return {
			text: "",
			other: false
		};
		const text = data.getData("text/plain") || "";
		let types = [];
		try {
			types = Array.from(data.types || []);
		} catch {}
		return {
			text,
			other: !text && types.some((t) => t !== "text/plain")
		};
	}
	const hooks = {
		gesture() {
			lastGesture = performance.now();
			inside = true;
			write(true);
		},
		outside() {
			leave();
		},
		active() {
			return !disposed && bridged();
		},
		wantsCopy() {
			return !disposed && owed !== null;
		},
		copy(data) {
			if (disposed || owed === null || !data) return false;
			data.setData("text/plain", owed);
			pageKnown = owed;
			pageOurs = owed !== "";
			owed = null;
			return true;
		},
		paste(data) {
			inside = true;
			if (!bridged()) return;
			const { text, other } = pasted(data);
			look(text, true, other);
		}
	};
	function handle(ev) {
		if (disposed) return;
		if (ev.type === "open") {
			inertLogged = false;
			return;
		}
		if (!inertLogged) bridged();
		if (ev.type !== "selection" || !bridged()) return;
		const my = ++seq;
		wlEmpty = !ev.mimes.length;
		if (ev.conn === 0 && !ev.mimes.length) {
			wlText = null;
			return;
		}
		if (ev.conn !== 0 && !ev.mimes.length) {
			const cleared = wlText;
			wlText = null;
			owed = verify = null;
			if (cleared !== null && pageOurs && cleared === pageKnown) {
				if (inside) {
					owed = "";
					write(false);
				} else verify = {
					write: "",
					ifPage: pageKnown
				};
			}
			return;
		}
		if (ev.conn === 0) {
			if (!taking) wlText = null;
			owed = verify = null;
			return;
		}
		owed = verify = null;
		wlText = null;
		if (!TEXT_MIMES.some((m) => ev.mimes.includes(m))) return;
		const wasInside = inside, left = leaves;
		readSelectionText(engine, { maxBytes }).then((text) => {
			if (my !== seq || disposed) return;
			if (text == null) {
				log(`clipboard: app ${ev.conn}'s selection could not be read as text (over ${maxBytes} bytes, or no answer)`);
				return;
			}
			wlText = text;
			if (!(wasInside && inside && leaves === left)) {
				verify = text === pageKnown ? null : {
					write: text,
					ifPage: pageKnown
				};
				return;
			}
			if (text === pageKnown) return;
			owed = text;
			write(false);
		}, () => {});
	}
	return {
		hooks,
		handle,
		dispose() {
			if (disposed) return;
			disposed = true;
			document.removeEventListener("focusin", onFocusIn);
			document.removeEventListener("focusout", onFocusOut);
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("blur", onWindowBlur);
			window.removeEventListener("focus", onWindowFocus);
		}
	};
}
