// Item X86-WINE-GARBAGE: small patch of the vendored SDK's vsock host (vendor/unkernel/_chunks/core.mjs, the kernel in the page),
// opt-ins that drop a copy of every byte that crosses (1-3) and most idle timers (4); without them the SDK does what it did.
// The page's main thread made 2-3 new arrays of every byte between an x86 program and its stub; WebKit collects that main-thread
// garbage only at its timed full collection (about every 30 s, docs/briefs/X86-WEBKIT-GROWTH.md), so Wine's hello-page freed
// 0.7-2.3 GB at once and the web process passed vm.max_map_count (65530) and crashed.
// 1. A packet from the guest is copied out of the kernel's memory into a new array (wasm_driver_vsock_send), and the connection
//    copies its payload once more (#data, bytes.slice()). When the host's own vsock (not a raw handler) takes the packet, it reads
//    it at once and keeps nothing of it (it keeps the slice), so the kernel option vsockSyncPacket (set here for that case only)
//    copies it into one array that is reused.
// 2. A connection copies every chunk written to it (#write, data.slice()). A connection whose writer never touches a chunk after
//    writing it sets conn.ownedWrites = true (inkwasi-link.js): the chunk is kept as it is.
// usage: node tools/patch-unkernel-vsock.mjs <core.mjs>   (called by tools/vendor-unkernel.sh; each anchor must match exactly once)
import fs from 'node:fs';
const [core] = process.argv.slice(2);
let s = fs.readFileSync(core, 'utf8');
const once = (from, to) => {
  const n = s.split(from).length - 1;
  if (n !== 1) {
    console.error(`patch-unkernel-vsock: anchor matched ${n} times: ${from.slice(0, 60)}`);
    process.exit(1);
  }
  s = s.replace(from, () => to);
};
// 1. VsockDevice: the reused array, on when the kernel says its packets are read at once
once(
  '\t#queue = [];\n\t#head = 0;\n\t#memory;\n\t#raise;\n\t#retry;\n\t#closed = false;\n',
  '\t#queue = [];\n\t#head = 0;\n\t#memory;\n\t#raise;\n\t#retry;\n\t#closed = false;\n\t#sync = false;\n\t#scratch;\n',
);
once(
  '\t\tthis.onPacket = opts.onPacket;\n\t\tthis.onInit = opts.onInit;\n\t}',
  '\t\tthis.onPacket = opts.onPacket;\n\t\tthis.onInit = opts.onInit;\n\t\tthis.#sync = !!opts.syncPacket;\n\t}',
);
once(
  '\t\t\t\tconst pkt = new Uint8Array(44 + n);',
  '\t\t\t\tif (this.#sync && !(this.#scratch?.length >= 44 + n)) this.#scratch = new Uint8Array(Math.max(44 + n, 65580));\n' +
    '\t\t\t\tconst pkt = this.#sync ? this.#scratch.subarray(0, 44 + n) : new Uint8Array(44 + n);',
);
once(
  '\t\t\tonPacket: opts.onVsockPacket,',
  '\t\t\tonPacket: opts.onVsockPacket,\n\t\t\tsyncPacket: opts.vsockSyncPacket,',
);
once(
  '\t\t\tonVsockPacket: raw ? raw.onPacket : vsock && ((pkt) => vsock.receive(pkt)),',
  '\t\t\tonVsockPacket: raw ? raw.onPacket : vsock && ((pkt) => vsock.receive(pkt)),\n\t\t\tvsockSyncPacket: !raw && !!vsock,',
);
// 2. Connection: ownedWrites
once(
  '\tonEstablished;\n\tconstructor(host, localPort, remotePort, state) {',
  '\tonEstablished;\n\townedWrites = false;\n\tconstructor(host, localPort, remotePort, state) {',
);
once('\t\t\t\tdata: data.slice(),', '\t\t\t\tdata: this.ownedWrites ? data : data.slice(),');
// 3. A data packet to the guest is made by copying the written bytes after a 44-byte header (encodeVsockPacket) and waits in the
//    device's queue until the kernel takes it. The bytes are the connection's own already (a copy, or an owned write) and are
//    never changed: with the kernel option the host's own vsock sets (sendParts), the queue keeps the header and a view of them,
//    and the kernel's read copies both (one copy fewer per byte from the page to the guest).
once(
  '\tdeliver(pkt) {\n\t\tif (!this.enabled || this.#closed) return;\n\t\tthis.#queue.push(pkt);\n\t\tthis.#raise();\n\t}\n',
  '\tdeliver(pkt) {\n\t\tif (!this.enabled || this.#closed) return;\n\t\tthis.#queue.push(pkt);\n\t\tthis.#raise();\n\t}\n' +
    '\tdeliverParts(h, payload) {\n\t\tif (!this.enabled || this.#closed) return;\n\t\tconst hd = encodeVsockPacket(h);\n' +
    '\t\tnew DataView(hd.buffer).setUint32(24, payload.length, true);\n' +
    '\t\tthis.#queue.push({\n\t\t\tlength: 44 + payload.length,\n\t\t\thd,\n\t\t\tpayload\n\t\t});\n\t\tthis.#raise();\n\t}\n',
);
once(
  '\t\t\t\tif (buf) {\n\t\t\t\t\tnew Uint8Array(this.#memory().buffer).set(pkt.subarray(0, max >>> 0), Number(buf));',
  '\t\t\t\tif (buf && pkt.hd) {\n\t\t\t\t\tconst u8 = new Uint8Array(this.#memory().buffer), m = max >>> 0;\n' +
    '\t\t\t\t\tu8.set(pkt.hd.subarray(0, m), Number(buf));\n\t\t\t\t\tif (m > 44) u8.set(pkt.payload.subarray(0, m - 44), Number(buf) + 44);\n' +
    '\t\t\t\t\tthis.stats.toGuest++;\n\t\t\t\t\tthis.stats.toGuestBytes += pkt.length;\n\t\t\t\t} else if (buf) {\n' +
    '\t\t\t\t\tnew Uint8Array(this.#memory().buffer).set(pkt.subarray(0, max >>> 0), Number(buf));',
);
once(
  '\t\t\tthis.#send(5, 0, item.data.subarray(item.at, item.at + n));',
  '\t\t\tthis.#host.sendData(this.header(5, 0), item.data.subarray(item.at, item.at + n));',
);
once(
  '\tsendPacket(pkt) {\n\t\tif (!this.#down) this.#send(pkt);\n\t}\n',
  '\tsendPacket(pkt) {\n\t\tif (!this.#down) this.#send(pkt);\n\t}\n' +
    '\tsendData(h, payload) {\n\t\tif (this.#down) return;\n' +
    '\t\tif (this.#sendParts) this.#sendParts(h, payload);\n\t\telse this.#send(encodeVsockPacket(h, payload));\n\t}\n',
);
once(
  '\tlog;\n\t#send;\n\t#conns = /* @__PURE__ */ new Map();',
  '\tlog;\n\t#send;\n\t#sendParts;\n\t#conns = /* @__PURE__ */ new Map();',
);
once(
  '\t\tthis.#send = opts.send;\n\t\tthis.bufferSize =',
  '\t\tthis.#send = opts.send;\n\t\tthis.#sendParts = opts.sendParts;\n\t\tthis.bufferSize =',
);
once(
  '\t\tsend: (pkt) => kernelRef?.vsock.deliver(pkt),\n',
  '\t\tsend: (pkt) => kernelRef?.vsock.deliver(pkt),\n\t\tsendParts: (h, payload) => kernelRef?.vsock.deliverParts(h, payload),\n',
);
// 4. (X86-WINE-GARBAGE2) An idle wait of the kernel (poll_oneoff that must wait) made a setTimeout for its deadline (and an
//    Atomics.waitAsync for a wait of 1-4 ms) and cleared it when an interrupt woke it first: one or two timers per idle, about
//    45,000 idles per 10 s while Wine runs. With the kernel option lightIdle (set by the page, uk-kernel.js) one timer is kept
//    for the earliest deadline asked: a timer that fires for an older deadline is set again for the current one, and the
//    wait ends when the timer for its own deadline (or an earlier one) fires, as before.
once(
  'function yieldToEventLoop() {',
  'function idleArm(k, at) {\n\tk.idleAt = at;\n\tif (at === Infinity) return;\n\tconst wait = at - performance.now();\n' +
    '\tif (!(k.idleTAt <= at)) {\n\t\tif (k.idleT !== void 0) clearTimeout(k.idleT);\n\t\tk.idleTAt = at;\n' +
    '\t\tk.idleT = setTimeout(() => {\n\t\t\tk.idleT = void 0;\n\t\t\tk.idleTAt = void 0;\n\t\t\tidleFire(k, at);\n\t\t}, Math.max(0, wait));\n\t}\n' +
    '\tif (wait >= 1 && wait < SHORT_WAIT_MS && !(k.idleSAt <= at)) {\n\t\tk.idleSAt = at;\n' +
    '\t\tshortWait(() => {\n\t\t\tif (k.idleSAt === at) k.idleSAt = void 0;\n\t\t\tidleFire(k, at);\n\t\t}, wait);\n\t}\n}\n' +
    'function idleFire(k, at) {\n\tconst w = k.idleWake;\n\tif (!w) return;\n\tif (k.idleAt <= at) w();\n\telse idleArm(k, k.idleAt);\n}\n' +
    'function yieldToEventLoop() {',
);
once(
  '\t\t\t\t\tk.idleWake = done;\n\t\t\t\t\tif (wait !== 1e400) timer = setTimeout(done, Math.max(0, wait));\n' +
    '\t\t\t\t\tif (wait >= 1 && wait < SHORT_WAIT_MS) shortWait(done, wait);\n',
  '\t\t\t\t\tk.idleWake = done;\n\t\t\t\t\tif (k.opts.lightIdle) idleArm(k, wait === 1e400 ? Infinity : performance.now() + Math.max(0, wait));\n' +
    '\t\t\t\t\telse {\n\t\t\t\t\t\tif (wait !== 1e400) timer = setTimeout(done, Math.max(0, wait));\n' +
    '\t\t\t\t\t\tif (wait >= 1 && wait < SHORT_WAIT_MS) shortWait(done, wait);\n\t\t\t\t\t}\n',
);
once(
  '\t\t\tvsockSyncPacket: !raw && !!vsock,',
  '\t\t\tvsockSyncPacket: !raw && !!vsock,\n\t\t\tlightIdle: !!opts.lightIdle,',
);
fs.writeFileSync(core, s);
