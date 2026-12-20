const MAX_RECORD = 256 * 1024 * 1024;
const reason = (e) => e instanceof Error && e.message ? e.message : String(e);
const SILENT = {
	onOpen() {},
	onMessage() {},
	onClose() {},
	onError() {}
};
const closeStream = (st) => {
	try {
		if (st && st.close) st.close();
	} catch {}
};
const isIterable = (s) => !!s && typeof s[Symbol.asyncIterator] === "function";

export function createStreamLink(source) {
	let cb = SILENT;
	let cur = null;
	let stopped = false;
	
	function finish(c, error) {
		if (c.closed) return;
		c.closed = true;
		if (cur === c) cur = null;
		if (error !== undefined) cb.onError(String(error));
		c.reader.cancel().catch(() => {});
		c.writer.abort().catch(() => {});
		closeStream(c.s);
		cb.onClose({ takenOver: false });
	}
	
	async function serve(st) {
		let c;
		try {
			c = {
				s: st,
				reader: st.readable.getReader(),
				writer: st.writable.getWriter(),
				closed: false,
				buffered: 0
			};
		} catch (e) {
			cb.onError(reason(e));
			cb.onClose({ takenOver: false });
			return;
		}
		cur = c;
		cb.onOpen();
		
		const head = new Uint8Array(4);
		let headFill = 0;
		let rec = null, recFill = 0;
		function feed(chunk) {
			const n = chunk.length;
			let off = 0;
			while (off < n && !c.closed) {
				if (rec === null) {
					let len;
					if (headFill === 0 && n - off >= 4) {
						len = (chunk[off] | chunk[off + 1] << 8 | chunk[off + 2] << 16 | chunk[off + 3] << 24) >>> 0;
						off += 4;
					} else {
						const take = Math.min(4 - headFill, n - off);
						head.set(chunk.subarray(off, off + take), headFill);
						headFill += take;
						off += take;
						if (headFill < 4) break;
						headFill = 0;
						len = (head[0] | head[1] << 8 | head[2] << 16 | head[3] << 24) >>> 0;
					}
					if (len < 1 || len > MAX_RECORD) return finish(c, `stream link: bad record length ${len}`);
					if (n - off >= len) {
						
						
						const msg = new Uint8Array(chunk.subarray(off, off + len));
						off += len;
						cb.onMessage(msg.buffer);
						continue;
					}
					rec = new Uint8Array(len);
					recFill = 0;
				}
				const take = Math.min(rec.length - recFill, n - off);
				rec.set(chunk.subarray(off, off + take), recFill);
				recFill += take;
				off += take;
				if (recFill === rec.length) {
					const msg = rec;
					rec = null;
					cb.onMessage(msg.buffer);
				}
			}
		}
		try {
			for (;;) {
				const { value, done } = await c.reader.read();
				if (c.closed) return;
				if (done) return finish(c);
				if (value && value.length) feed(value);
			}
		} catch (e) {
			finish(c, reason(e));
		}
	}
	return {
		start(callbacks) {
			if (stopped) return;
			cb = callbacks;
			const failed = (e) => {
				
				cb.onError(reason(e));
				cb.onClose({ takenOver: false });
			};
			if (isIterable(source)) {
				(async () => {
					for await (const st of source) {
						if (stopped) {
							closeStream(st);
							break;
						}
						await serve(st);
					}
				})().catch(failed);
			} else {
				Promise.resolve(source).then((st) => stopped ? closeStream(st) : serve(st), failed);
			}
		},
		
		
		
		close() {
			if (stopped) return;
			stopped = true;
			cb = SILENT;
			if (cur) finish(cur);
			if (isIterable(source) && typeof source.close === "function") {
				try {
					source.close();
				} catch {}
			}
		},
		send(bytes) {
			const c = cur;
			if (!c) return;
			const n = bytes.length;
			const rec = new Uint8Array(4 + n);
			new DataView(rec.buffer).setUint32(0, n, true);
			rec.set(bytes, 4);
			c.buffered += n;
			
			c.writer.write(rec).then(() => {
				c.buffered -= n;
			}, (e) => finish(c, reason(e)));
		},
		get bufferedAmount() {
			return cur ? cur.buffered : 0;
		}
	};
}
