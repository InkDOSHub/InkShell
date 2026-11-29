# M16: copies in the unkernel SDK host channels and the garbage they leave in WebKit

Item M16 (measure, 1 pt). SDK = `vendor/unkernel/_chunks/core.mjs` (the host side, MIT part) + InkShell's
`inkwasi.js` / `mnt-fs.js`. The page boots the kernel with `worker: false` (`unkernel.js`), so the kernel,
its wasm Memory (guest RAM) and every host channel run in the page's main thread: all the copies below live in
the WebKit web content process.

Measure: `tests/m16-sdk-copies.mjs` (`m16-sdk-copies.yml`, 1 job, WebKit only). See "Measured" at the end.
WebKit on Linux (WPE) is not iPad Safari; same engine (JSC), so the rule should hold there [ESTIMADO].

## Map: page bytes to guest memory

### 1. Network (Wisp over WebSocket to the guest's virtual NIC), host to guest

| step | code | allocation per byte |
|---|---|---|
| a. WebSocket message | `wispBackend` `s.onmessage`: `new Uint8Array(e.data)` (view), `m.subarray(5)` to `onData` | 1x (the browser's ArrayBuffer, up to 64 KB per Wisp packet) |
| b. TCP send queue | `TcpConn` `onData`: `sendq.push(u8)` (keeps a reference until the guest ACKs) | 0 (but keeps (a) alive up to 512 KB per connection) |
| c. one Ethernet frame per segment | `NetStack.sendTcp`: `new Uint8Array(34 + l4len)` + `sendq.copyTo(f, ...)`, `new DataView` | 1x, in MSS-size pieces (~1.5 KB) |
| d. RX queue | `Kernel.receiveFrame`: `netRx.push(frame)` | 0 |
| e. guest write | `wasm_driver_net_recv`: `k.u8().set(f.subarray(0, max), buf)` (new view of the Memory per call) | guest RAM (needed) |

Guest to host (ACKs, requests): `wasm_driver_net_send` `k.u8().slice(p, p + len)` per frame (1x, small).
Total: **2 JS buffers per byte received** (1 browser + 1 SDK), plus per-segment small objects (DataView, view).

### 2. vsock host to guest (9p `/mnt` reads, inkwasi replies, any `conn.writable`)

| step | code | allocation per byte |
|---|---|---|
| a. source | `mnt-fs.js` `piece()`: `blob.slice(a, b).arrayBuffer()` 1 MB pieces (cached, 16 MB cap) | 1x (cache, bounded) |
| b. read result | `mnt-fs.js` `Reader.read`: `new Uint8Array(len)` + `out.set(...)` | 1x |
| c. 9p reply | `serve9p` `Tread`: `new Writer(11 + n).bytes(data)` | 1x |
| d. stream write | `Connection#write`: `this.#tx.push({ data: data.slice(), ... })` + a Promise per write | 1x |
| e. vsock packet | `Connection#send` -> `encodeVsockPacket`: `new Uint8Array(44 + n)` + `pkt.set(payload, 44)`, per `maxPayload` (16-64 KB) | 1x |
| f. queue + guest write | `VsockDevice.deliver` queue; `wasm_driver_vsock_recv`: `new Uint8Array(memory.buffer).set(pkt.subarray(...))` | guest RAM (needed) |

Total 9p read: **4 JS buffers per byte** (a is bounded by the cache; b, c, d, e are pure garbage). inkwasi
reply path (stdout/stdin data of WASM programs): `Link.call` `new Uint8Array(64 + dl)`, `Link.send`
`new Uint8Array(8 + n)`, then d, e: 4 buffers per byte.

### 3. vsock guest to host (inkwasi: the guest stub sends a module, or a program's write/read data)

| step | code | allocation per byte |
|---|---|---|
| a. packet out of guest RAM | `wasm_driver_vsock_send`: `new Uint8Array(44 + n)` + 2 `set` | 1x |
| b. stream chunk | `Connection#data`: `this.#rx.push(bytes.slice())`, then `ReadableStream.enqueue` | 1x |
| c. frame | `inkwasi.js` `Reader.take`: into the final module buffer (module send) or `new Uint8Array(n)` (calls) | 1x (module: kept until compiled) |
| d. reply payload | `Link.loop`: `f.p.slice(8)` (call replies), then `data.set` into the SharedArrayBuffer | 1x |
| e. compile | `WebAssembly.compile(bytes)` (engine keeps its own copy + code) | engine |

Total module read-back: **2 garbage buffers per byte + the 31 MB module buffer**; per-call replies: 3.

### 4. WASM program pipes (stdin/stdout through the bridge; input from M15 #162)

Each `read`/`write` of a WASM program is one synchronous round trip: Worker -> SharedArrayBuffer (or, without
cross-origin isolation, service worker XHR + BroadcastChannel) -> page `prog.request` -> `Link.call` -> vsock (path 2)
-> guest stub does the real syscall on its fd -> reply over vsock (path 3) -> `data.set` into the SAB -> Worker.
Per byte: `data.slice` from the SAB + 4 buffers out + 3 back = **~7-8 JS buffers per byte moved through a pipe**, plus
2-4 Promises and stream reads per call. A `gzip -c | gzip -dc` pair with both programs as WASM pushes every byte
through this twice (producer write, consumer read), on the page main thread that also runs the kernel.

- **Speed**: the same copy/channel pattern explains slow pipe input: cost per call is the round trip plus copies of up
  to 2 MB (`BUFSZ`); the main thread alternates between running the kernel and serving calls. [ESTIMADO]
- **Start +30-60 ms**: not copies (bytes are small); it is Worker/Module/stub round trips (M9: ~20 ms bridge, M15).
- **The 900 s hang in WebKit**: copies alone do not deadlock. Likely the same channel's flow control: host writes stop
  at `#credit() <= 0` and retry every `CREDIT_RETRY_MS` = 500 ms; the SW path answers `pending` every 12 s; and the
  2 programs' calls are served by one main thread that also runs the kernel. Not proven by this item [ESTIMADO]; it
  needs a trace of the vsock credit/stats during the hang (cheap: log `vm.kernel.vsock.stats` and host stats every 5 s).

## Root cause

**WebKit keeps ~1 byte of PSS for every byte allocated in a short-lived typed array, at any size, until a rare full
GC; every channel allocates 2-4 such buffers per byte on the main thread.** Measured control (plain JS in the page,
kernel idle, nothing kept): 64 MB churned in 1514 B, 65580 B or 131072 B `Uint8Array`s leaves +67 / +65 / +64 MB of
anonymous memory (1.05 / 1.02 / 1.00 bytes per byte) and it is still there after 15 s [CI-WebKit]. So the garbage is
not one bad copy or one size class: it is the number of buffers allocated per byte. JSC does not start a full
collection for out-of-line ArrayBuffer bytes soon enough; when one does run, it is returned (the 9p step after the
churn dropped other anon by -171 MB [CI-WebKit]). That is also why the M11 GC nudge (allocate and drop a 64 MB
ArrayBuffer) did nothing: it is one more allocation of the same kind. Chromium collects the same garbage (CDP GC
-106 MB, M11). The fix is in our hands only as **fewer allocations per byte**: each removed copy saves ~1 byte of
PSS per byte moved.

## Fix plan (root cause, not a workaround)

One change in the SDK's host side covers network, 9p and the bridge together, since all three end in the same two
places (`VsockDevice`/`Connection` for vsock, `NetStack.sendTcp`/`receiveFrame` for the NIC):

1. **Write straight into guest RAM at `*_recv` time** (zero intermediate buffers): the RX queues hold descriptors
   (header fields + a view of the source bytes), not packets. `wasm_driver_vsock_recv` writes the 44-byte header and
   copies the payload view directly into guest memory; `wasm_driver_net_recv` builds the Ethernet/IP/TCP header in guest
   memory and runs `sendq.copyTo(guestU8, ...)` there. Removes (1c), (2e).
2. **Drop defensive copies on owned buffers**: `Connection#write` takes ownership (`data.slice()` only when the caller
   asks to keep the buffer); `Connection#data` hands a view out of a reused RX ring instead of `bytes.slice()`.
   Removes (2d), (3b).
3. **Producers write into reusable buffers**: 9p `Tread` reads into a pooled `msize` buffer (`file.read(off, n, into)`),
   `mnt-fs.js` `read(..., into)`, inkwasi `Link` frames from a pooled buffer. Removes (2b), (2c), the inkwasi frames.
4. **Pipes (follows from 1-3 + one InkShell change)**: with the copies gone a pipe call is 1 copy each way; then serve a
   WASM->WASM pipe without the guest round trip only if a trace shows the hang is flow control (separate item).

Cost / gain:

| step | where | license | pts | expected gain |
|---|---|---|---|---|
| 1 + 2 (vsock + NIC, zero-copy recv, no defensive copies) | `vendor/unkernel` core.mjs (SDK host side) | MIT part of the SDK | 2 | ~-1 byte per byte per removed copy (measured rule): network 3.7 -> ~2.7 (WebSocket side stays), 9p ~4.5 -> ~2.5, bridge read-back -2 per byte; `apk add python3` +310 -> ~+220 MB, 1st python3 +150 -> ~+90 [ESTIMADO] |
| 3 (pooled 9p/mnt-fs/inkwasi buffers) | core.mjs serve9p + InkShell `mnt-fs.js`, `inkwasi.js` | MIT + own code | 1 | 9p ~2.5 -> ~1 (Blob read stays), pipes ~8 -> ~2 buffers per byte (also faster) [ESTIMADO] |
| 4 (biggest single cut for `apk add` + 1st run, from M11c) | keep big .wasm out of the guest: page fetches/caches the module, guest file = stub with sha256 | own code | 2 | removes the 31 MB download + read-back through the channels entirely: est. -200 to -300 MB [ESTIMADO] |
| hang trace (vsock credit/stats during `gzip -c \| gzip -dc`) | test only | own | 1 (measure) | decides whether the hang is this channel's flow control |

- The fix stays in the MIT SDK (host side JS: `VsockDevice`, `VsockHost`/`Connection`, `NetStack`, `serve9p`);
  no kernel (GPL) change: the guest still sees the same packets.
- Steps 1-2 cover network, 9p and bridge together (same two recv paths). Upstreaming to pithings/unkernel is the
  durable place; until then a small patch on the vendored core.mjs (patch file kept with the vendor, re-applied on
  update).

## Measured

`tests/m16-sdk-copies.mjs`, run 46273682391, WebKit (Playwright latest), `?mem=384`, PSS of the web content process,
"other anon" = anonymous memory except the guest RAM reservation [CI-WebKit]:

| path | MB in | Δ other anon MB | bytes of garbage per byte in | copies in JS (code) |
|---|---|---|---|---|
| JS churn control, 1514 B arrays | 64 | +67 | **1.05** | 1 per byte |
| JS churn control, 65580 B arrays | 64 | +65 | **1.02** | 1 per byte |
| JS churn control, 131072 B arrays | 64 | +64 | **1.00** | 1 per byte |
| Wisp TCP: `wget` 31 MB to /dev/null | 31 | +116 (total PSS +143) | **3.74** | 2 SDK/page + the WebSocket's own (network process IPC) |
| 9p `/mnt` read (`cat` 64 MB), stock SDK | 64 | not measurable here: a full GC ran during it (-171) | 4-5 [ESTIMADO] (4 page buffers + Blob read) | 4 |
| 9p `/mnt` read, test-only nocopy vsock patch (no `slice()` in `Connection#write`, no 44+n packet) | 64 | +220 (total PSS +284) | **3.44** | 2 page buffers + Blob read |
| inkwasi module read-back (1st python3 run, 31 MB), from M11/M11c | 31 | +145 / +154 total PSS | ~4.7 incl. compile [CI-WebKit, M11c] | 2 + module buffer + engine |

All remained after 15 s rest (Δ -1 to -3 MB). Guest RAM grew 27 -> 91 MB in the 9p read (guest page cache, needed).
The nocopy patch was only a probe of the vsock part; with 9p's other 2 buffers (`mnt-fs.js` `Reader.read` out, 9p
`Writer`) and the Blob read still there it stays at 3.44, which fits "~1 byte per allocated byte". Stock 9p was not
measured cleanly (the GC in that step); 1 CI round used of 2, no second round (owner credit).
