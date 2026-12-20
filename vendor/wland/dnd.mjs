
















































import { DND_COPY, DND_MOVE, TEXT_MIMES } from "./engine.mjs";

export function dropTypes(types) {
	const web = [], wayland = [];
	for (const t of types) {
		const type = t.toLowerCase();
		if (web.includes(type)) continue;
		if (type === "text/plain") wayland.push(...TEXT_MIMES);
		else if (type === "text/html" || type === "text/uri-list") wayland.push(type);
		else continue;
		web.push(type);
	}
	return {
		web,
		wayland
	};
}

export function dropData(get, web, maxBytes = 4 * 1024 * 1024) {
	const out = {};
	const enc = new TextEncoder();
	for (const type of web) {
		let v = get(type) || "";
		if (!v) continue;
		if (type === "text/uri-list") v = v.split(/\r?\n/).filter((l) => l !== "").map((l) => `${l}\r\n`).join("");
		
		if (v.length * 3 > maxBytes && enc.encode(v).length > maxBytes) continue;
		if (type === "text/plain") for (const m of TEXT_MIMES) out[m] = v;
		else out[type] = v;
	}
	return out;
}

export function dropActions(effectAllowed) {
	switch (effectAllowed) {
		case "none": return 0;
		case "copy":
		case "link":
		case "copyLink": return DND_COPY;
		case "move": return DND_MOVE;
		default: return DND_COPY | DND_MOVE;
	}
}

export function dropEffect(action, effectAllowed) {
	if (action === DND_MOVE) return "move";
	if (action === DND_COPY) return effectAllowed === "link" || effectAllowed === "linkMove" ? "link" : "copy";
	return "none";
}

export function dropPlan(types, fileTypes, hook) {
	const { web, wayland } = dropTypes(types);
	const plan = {
		web,
		wayland,
		files: "none",
		fileTypes: []
	};
	if (!fileTypes.length && !types.includes("Files")) return plan;
	if (hook) {
		if (!web.includes("text/uri-list")) {
			plan.files = "uris";
			wayland.push("text/uri-list");
		}
		return plan;
	}
	for (const t of fileTypes) {
		const type = t.toLowerCase();
		if (!type || wayland.includes(type) || plan.fileTypes.includes(type)) continue;
		plan.fileTypes.push(type);
	}
	if (plan.fileTypes.length) {
		plan.files = "content";
		wayland.push(...plan.fileTypes);
	}
	return plan;
}

export function uriList(entries) {
	return entries.map((e) => e.trim()).filter((e) => e !== "").map((e) => `${e.startsWith("/") ? `file://${e.split("/").map(encodeURIComponent).join("/")}` : e}\r\n`).join("");
}

export function dropFileData(plan, files, hook, maxBytes = 4 * 1024 * 1024) {
	if (!files.length) return null;
	if (plan.files === "uris") {
		if (!hook) return null;
		return Promise.resolve().then(() => hook([...files])).then((list) => {
			const text = list ? uriList(list) : "";
			return text ? { "text/uri-list": text } : {};
		});
	}
	if (plan.files !== "content") return null;
	const chosen = [];
	for (const type of plan.fileTypes) {
		const f = files.find((f) => f.type.toLowerCase() === type && f.size <= maxBytes);
		if (f) chosen.push([type, f]);
	}
	if (!chosen.length) return null;
	return Promise.all(chosen.map(async ([type, f]) => [type, new Uint8Array(await f.arrayBuffer())])).then((pairs) => Object.fromEntries(pairs.filter(([, b]) => b.length <= maxBytes)));
}

export function finishDrop(engine, plan, get, files, options = {}) {
	const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
	const log = options.log || (() => {});
	const sync = dropData(get, plan.web, maxBytes);
	let later;
	try {
		later = dropFileData(plan, files, options.hook, maxBytes);
	} catch (e) {
		later = Promise.reject(e);
	}
	if (!later && !Object.keys(sync).length) {
		engine.dragCancel();
		log("dnd: nothing to drop (no file within the size cap, no text): cancelled");
		return Promise.resolve(false);
	}
	if (!later) {
		engine.dragData(sync);
		engine.dragDrop();
		return Promise.resolve(true);
	}
	engine.dragDrop(true);
	return new Promise((resolve) => {
		let done = false;
		const give = (extra) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			const data = {
				...sync,
				...extra
			};
			if (!options.stale?.()) engine.dragData(Object.keys(data).length ? data : null);
			resolve(true);
		};
		const timer = setTimeout(() => {
			log(`dnd: the dropped files were not ready within ${options.timeoutMs ?? 3e4} ms; dropped without them`);
			give({});
		}, options.timeoutMs ?? 3e4);
		later.then(give, (e) => {
			log(`dnd: the dropped files could not be read or placed (${e}); dropped without them`);
			give({});
		});
	});
}

const STALE_MS = 2e3;
export function createDndBridge(options) {
	const { engine, view, input, container } = options;
	const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
	const log = options.log || (() => {});
	const now = () => Math.round(performance.now()) >>> 0;
	let disposed = false;
	let inertLogged = false;
	let drag = null;
	let begun = 0;
	
	
	
	
	let enteredInside = false;
	let enteredFresh = false;
	const inside = (t) => !!t && container.contains(t);
	
	const listening = [];
	function on(type, fn, capture = true) {
		document.addEventListener(type, fn, capture);
		listening.push([
			type,
			fn,
			capture
		]);
	}
	function begin(ev) {
		const dt = ev.dataTransfer;
		if (!dt) return false;
		const fileTypes = [];
		if (dt.items) {
			for (let i = 0; i < dt.items.length; i++) if (dt.items[i].kind === "file") fileTypes.push(dt.items[i].type);
		}
		const plan = dropPlan([...dt.types], fileTypes, !!options.files);
		
		const actions = dropActions(dt.effectAllowed) & (plan.files === "none" ? DND_COPY | DND_MOVE : DND_COPY);
		if (!plan.wayland.length || !actions) return false;
		if (engine.selectionBridged() !== true) {
			if (engine.selectionBridged() === false && !inertLogged) {
				inertLogged = true;
				log("dnd: the relay can't write the page's bytes to apps (no FEATURE selection_cache); drags from the page are not bridged on this link");
			}
			return false;
		}
		if (!engine.dragBegin(plan.wayland, actions)) return false;
		begun++;
		const d = {
			plan,
			effectAllowed: dt.effectAllowed,
			at: {
				x: ev.clientX,
				y: ev.clientY
			},
			target: "",
			stale: undefined,
			
			grab: input.grab(-1, { onEnd: (reason) => {
				if (reason !== "end" && drag === d) cancel();
			} })
		};
		drag = d;
		log(`dnd: a page drag of ${[...plan.web, ...plan.files === "uris" ? ["files (as text/uri-list)"] : plan.fileTypes.map((t) => `a ${t} file`)].join(", ")} over the desktop`);
		return true;
	}
	function motion(d, ev) {
		d.at = {
			x: ev.clientX,
			y: ev.clientY
		};
		clearTimeout(d.stale);
		d.stale = setTimeout(() => {
			if (drag === d) cancel();
		}, STALE_MS);
		const t = view.surfaceAt(ev.clientX, ev.clientY) || {
			conn: 0,
			surface: 0,
			x: 0,
			y: 0
		};
		const key = `${t.conn}:${t.surface}:${t.x}:${t.y}`;
		if (key === d.target) return;
		d.target = key;
		engine.dragMotion(t.conn, t.surface, now(), t.x, t.y);
	}
	function end(d) {
		clearTimeout(d.stale);
		if (drag === d) drag = null;
		d.grab.end(d.at);
	}
	function cancel() {
		const d = drag;
		if (!d) return;
		drag = null;
		engine.dragCancel();
		end(d);
	}
	on("dragenter", (ev) => {
		enteredInside = inside(ev.target);
		enteredFresh = true;
		setTimeout(() => {
			enteredFresh = false;
		}, 0);
		if (!enteredInside) return;
		ev.preventDefault();
		if (!drag && !begin(ev)) return;
		if (drag) motion(drag, ev);
	});
	on("dragover", (ev) => {
		if (!inside(ev.target)) return;
		
		
		ev.preventDefault();
		const dt = ev.dataTransfer;
		if (!drag) {
			if (dt) dt.dropEffect = "none";
			return;
		}
		motion(drag, ev);
		if (dt) dt.dropEffect = dropEffect(engine.dragAction(), drag.effectAllowed);
	});
	on("dragleave", (ev) => {
		if (!drag || !inside(ev.target)) return;
		const to = ev.relatedTarget;
		const stays = to ? inside(to) : enteredFresh && enteredInside;
		if (!stays) cancel();
	});
	on("drop", (ev) => {
		if (!inside(ev.target)) return;
		ev.preventDefault();
		const d = drag;
		if (!d) return;
		const dt = ev.dataTransfer;
		motion(d, ev);
		drag = null;
		if (!engine.dragAction() || !dt) {
			engine.dragCancel();
			end(d);
			return;
		}
		
		
		const files = d.plan.files === "none" ? [] : [...dt.files ?? []];
		const seq = begun;
		void finishDrop(engine, d.plan, (t) => dt.getData(t), files, {
			hook: options.files,
			maxBytes,
			timeoutMs: options.filesTimeout,
			stale: () => begun !== seq,
			log
		}).then((dropped) => {
			if (dropped) log(`dnd: dropped (${d.plan.web.length ? d.plan.web.join(", ") : ""}${files.length ? ` ${files.length} file(s)` : ""})`);
		});
		end(d);
	});
	
	
	on("dragend", () => cancel());
	on("pointerdown", () => cancel());
	return {
		handle(ev) {
			if (disposed) return;
			
			if ((ev.type === "close" || ev.type === "open") && drag) {
				const d = drag;
				drag = null;
				end(d);
			}
		},
		active: () => drag !== null,
		dispose() {
			if (disposed) return;
			disposed = true;
			cancel();
			for (const [type, fn, capture] of listening.splice(0)) document.removeEventListener(type, fn, capture);
		}
	};
}
