










import { createEngine, createWsLink } from "./engine.mjs";
import { createView, watchOutput } from "./view.mjs";
import { createInput } from "./input.mjs";
import { createWindowManager } from "./wm.mjs";
import { createClipboardBridge } from "./clipboard.mjs";
import { createDndBridge } from "./dnd.mjs";
import { reconnecting } from "./link-ws.mjs";
export * from "./engine.mjs";
export * from "./view.mjs";
export * from "./input.mjs";
export * from "./wm.mjs";
export * from "./clipboard.mjs";
export * from "./dnd.mjs";

export function frameInterval() {
	const deltas = [];
	let last = -1, estimate = 0;
	return (time) => {
		if (last >= 0 && time > last) {
			deltas.push(time - last);
			if (deltas.length > 15) deltas.shift();
			if (deltas.length >= 5) {
				const sorted = [...deltas].sort((a, b) => a - b);
				estimate = sorted[sorted.length >> 1];
			}
		}
		last = time;
		return estimate;
	};
}

export async function createWland(options) {
	const { container, scale } = options;
	if (!container) throw new Error("createWland: options.container is required");
	
	if (scale != null && !(typeof scale === "number" && Number.isFinite(scale) && scale > 0)) {
		throw new RangeError(`createWland: scale ${scale} is not a positive number`);
	}
	const onEvent = options.onEvent || (() => {});
	const onWindowsChange = options.onWindowsChange || (() => {});
	
	
	const each = (handle, ev) => {
		try {
			handle(ev);
		} catch (e) {
			queueMicrotask(() => {
				throw e;
			});
		}
	};
	const log = (line) => each(onEvent, {
		type: "log",
		line
	});
	const view = createView({
		container,
		webgl: options.webgl,
		log,
		onWindowsChange,
		mount: options.mount,
		unmount: options.unmount,
		focusOnMap: options.autoFocus !== false,
		manageDisplay: options.manageDisplay
	});
	
	let engine, input, wm;
	let clip = null;
	let dnd = null;
	let output;
	let raf = 0;
	let disposed = false;
	
	const teardown = () => {
		disposed = true;
		engine?.dispose();
		cancelAnimationFrame(raf);
		output?.();
		wm?.dispose();
		dnd?.dispose();
		clip?.dispose();
		input?.dispose();
		view.dispose();
	};
	
	
	
	let sessionLink = false;
	const defaultLink = () => {
		const ws = createWsLink(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
		return options.reconnect === false ? ws : reconnecting(ws, () => sessionLink && !disposed);
	};
	try {
		engine = await createEngine({
			wasm: options.wasm,
			link: options.link || defaultLink(),
			buffers: options.buffers,
			gpu: options.gpu,
			decorations: options.decorations,
			keymap: options.keymap,
			
			
			rgba: !view.webgl,
			onEvent(ev) {
				if (ev.type === "open") sessionLink = false;
				else if (ev.type === "synced") sessionLink = true;
				
				
				each(view.handle, ev);
				each(input.handle, ev);
				each(wm.handle, ev);
				if (clip) each(clip.handle, ev);
				if (dnd) each(dnd.handle, ev);
				each(onEvent, ev);
				
				if (ev.type === "open" && !raf && !disposed) raf = requestAnimationFrame(frame);
			}
		});
		if (options.clipboard !== false) clip = createClipboardBridge({
			engine,
			container,
			log
		});
		input = createInput({
			engine,
			view,
			container,
			onFocusChange: options.onFocusChange || onWindowsChange,
			clipboard: clip?.hooks,
			autoFocus: options.autoFocus
		});
		wm = createWindowManager({
			engine,
			view,
			input,
			container,
			log,
			browserFullscreen: options.browserFullscreen,
			shortcuts: options.shortcuts,
			interactive: options.interactive,
			
			positions: !options.mount
		});
		if (options.dnd !== false) {
			const o = typeof options.dnd === "object" && options.dnd ? options.dnd : {};
			dnd = createDndBridge({
				engine,
				view,
				input,
				container,
				log,
				files: o.files,
				filesTimeout: o.filesTimeout
			});
		}
		output = watchOutput(engine, container, scale);
	} catch (e) {
		teardown();
		throw e;
	}
	const eng = engine, inp = input, mgr = wm, out = output;
	
	
	const interval = frameInterval();
	const frame = (t) => {
		eng.tick(t, interval(t));
		if (!disposed) raf = requestAnimationFrame(frame);
	};
	eng.start();
	return {
		engine: eng,
		view,
		input: inp,
		wm: mgr,
		
		output: {
			setSize: out.setSize,
			setScale: out.setScale,
			state: out.state
		},
		dispose() {
			if (disposed) return;
			teardown();
		},
		windows: () => view.windows().map((w) => ({
			key: w.key,
			title: w.title,
			appId: w.appId,
			decorated: w.decorated,
			focused: inp.focused(w.conn, w.surface),
			maximized: w.maximized,
			fullscreen: w.fullscreen,
			minimized: w.minimized,
			raise() {
				if (view.window(w.conn, w.surface)?.minimized) return mgr.restore(w.conn, w.surface);
				view.raise(w.conn, w.surface);
				inp.focus(w.conn, w.surface);
			},
			minimize: () => mgr.minimize(w.conn, w.surface),
			restore: () => mgr.restore(w.conn, w.surface),
			setMaximized: (on) => mgr.setMaximized(w.conn, w.surface, on),
			setFullscreen: (on) => mgr.setFullscreen(w.conn, w.surface, on),
			close: () => eng.close(w.conn, w.surface),
			setVisible: (visible) => eng.setVisible(w.conn, w.surface, visible)
		}))
	};
}
