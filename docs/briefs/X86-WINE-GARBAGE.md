# X86-WINE-GARBAGE: fewer copies of each bridge byte on the page's main thread

1. **Question**: Wine's `wine cmd /c echo hello-page` crashed the WebKit page with the default vm.max_map_count (65530) and the
   GC nudge off (owner: it stays off). WebKit collects the page main thread's garbage only at its timed full collection (about
   every 30 s, `docs/briefs/X86-WEBKIT-GROWTH.md`); each collection freed 0.7-2.3 GB at once and the web process's mappings
   jumped past 65530. Can the main thread make less garbage, with nothing slower and nothing else changed?
2. **Already tried (records)**: X86-WEBKIT-MEM #1067 (GC nudge in the x86 Worker; off by default, owner 28/12), X86-NUDGE-PY
   #1070 (python3 with the nudge on/off, measure only), X86-WEBKIT-GROWTH #1071 (growth = main-thread garbage collected late;
   tried frames as views of the SDK's chunk in `Reader.take`: no gain, frames span chunks; left open: "a reused reply buffer per
   Link", "fewer copies in the SDK's vsock path"), X86-WINE-WEBKIT #1077 (a main-thread nudge made hello-page finish, ruled
   out as a default). This item does the two options #1071 left open; it adds no nudge.
3. **Where the bytes went** [container-WebKit 26.6], a test-only profiler of typed-array bytes made on the main thread
   (`new TypedArray(n)`, `slice`, attributed by stack), Wine hello-page, first 210 s:
   | Copy (per byte crossing)                                    | Before MB | After MB |
   | ----------------------------------------------------------- | --------- | -------- |
   | guest -> page: `wasm_driver_vsock_send` packet (SDK)        | 425       | 0 (reused array) |
   | guest -> page: `#data` slice (SDK)                          | 396       | 470      |
   | guest -> page: `Reader.take` frame (bridge)                 | 462       | 0 (into the program's shared buffer) |
   | page -> guest: `serve` slice (bridge)                       | 308       | 0 (a view; `Link.call` copies it) |
   | page -> guest: `Link.call` + `Link.send` frames (bridge)    | 361 + 295 | 424 (one frame; measured before the frame reuse commit) |
   | page -> guest: `#write` slice (SDK)                         | 425       | 0 (`conn.ownedWrites`) |
   | page -> guest: `encodeVsockPacket` (SDK)                    | 442       | 11 (headers only: header + view) |
   | all typed arrays (incl. the test's own sysroot copy, 84 MB) | 3,279     | 1,145    |
   python3 -c 'print(1)', 5 runs: typed-array bytes 199 -> 66 MB; web process Rss growth per run 66 -> 32 MB (lower = better).
4. **Change**: bridge (`inkwasi-link.js`, `inkwasi-run.js`, `inkwasi-program.js`): answers go straight into the program's
   shared buffer, the request frame is written as made (no second copy), the call bytes are a view, frame heads reuse one
   array, and the frame array is reused when no call waits for its answer. SDK: `tools/patch-unkernel-vsock.mjs` (run by
   `tools/vendor-unkernel.sh`, tag `.b9`), three opt-ins; the SDK's default is unchanged: a reused packet array when the page's
   own vsock host reads packets at once (not a raw handler), `conn.ownedWrites` (a writer that never touches a chunk after
   writing it), data packets to the guest queued as header + view (copied once, into the kernel's memory).
5. **Wine hello-page in WebKit, default (nudge off), vm.max_map_count 65530** [container-WebKit 26.6]: see the PR for the table
   (runs, time, max mappings, Rss).
6. **What remains**: the typed arrays are now ~15% of the main thread's garbage. The rest is small objects of the SDK's host
   code per guest event, counted in Wine's steady phase (per 10 s): ~270k `new Promise`, 45k `setTimeout`, 66k `clearTimeout`,
   9k `Atomics.waitAsync`, 75k kernel task switches (one JSPI suspension and a Promise each), 45k idle waits
   (`poll_oneoff`: subscription objects, BigInts, a Promise, a timer: ~830 bytes each, microbenchmark), ~21k bridge calls.
   That is the SDK's design (a JSPI stack per guest task), not a copy; cutting it is an upstream question.
