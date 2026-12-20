
export function createWsLink(url) {
	let ws;
	let closed = false;
	return {
		start({ onOpen, onMessage, onClose, onError }) {
			if (closed) return;
			ws = new WebSocket(url);
			ws.binaryType = "arraybuffer";
			ws.onopen = () => onOpen();
			ws.onerror = () => onError("connection error");
			
			ws.onclose = (ev) => onClose({ takenOver: ev.code === 4e3 });
			ws.onmessage = (ev) => onMessage(ev.data);
		},
		send(bytes) {
			ws.send(bytes);
		},
		
		close() {
			closed = true;
			if (!ws) return;
			ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
			ws.close();
		},
		get bufferedAmount() {
			return ws ? ws.bufferedAmount : 0;
		}
	};
}

const RETRY_FIRST = 500, RETRY_MAX = 1e4;

export function reconnecting(link, wanted) {
	let cb = null;
	let timer;
	let delay = 0;
	let closed = false;
	const relay = {
		onOpen() {
			delay = 0;
			cb.onOpen();
		},
		onMessage: (data) => cb.onMessage(data),
		onError: (detail) => cb.onError(detail),
		onClose(info) {
			cb.onClose(info);
			if (closed || info.takenOver || !wanted()) return;
			delay = Math.min(delay ? delay * 2 : RETRY_FIRST, RETRY_MAX);
			timer = setTimeout(() => {
				timer = undefined;
				if (!closed) link.start(relay);
			}, delay);
		}
	};
	return {
		start(callbacks) {
			if (closed) return;
			cb = callbacks;
			link.start(relay);
		},
		send: (bytes) => link.send(bytes),
		get bufferedAmount() {
			return link.bufferedAmount;
		},
		close() {
			closed = true;
			clearTimeout(timer);
			link.close();
		}
	};
}
