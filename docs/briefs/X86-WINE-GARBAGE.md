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
7. **Next step, X86-WINE-GARBAGE2** (branch on top of this item): the two cuts left above, then the same WebKit check.
   - Records first: parked reads came with X86-WINE-NEXT (b34abef8: a read with two or more green threads answers AGAIN and
     the thread is parked, `remote.mjs` waitCall, tried again every 5 ms by the scheduler); X86-EPOLL (#1028) waits on the
     program's own pipes/eventfds/epoll sets in `os/fdio.mjs` (not stub fds); X86-BRIDGE-SIG (#1063) makes a parked call give
     EINTR on a signal; X86RUN-EXEC (#1066) does not touch the parked path. No earlier change waited on a stub fd's readiness
     and no earlier change touched the SDK's idle timers.
   - x86jit: a parked stub call (read, recvmsg, sendmsg, accept4) names its fd and poll events; the scheduler asks the stub
     once for all parked fds (`poll(2)`, no wait, at most every 10 ms while a thread runs; when no thread can run, one poll
     that waits up to the first timeout (cap 1 s), cut by a signal with EINTR as any stub call), and tries a call again only
     when its fd is ready (or every 1 s). Stub calls of the three Wine processes that park a thread, one hello-page run each
     [container-WebKit 26.6, test-only counter]: 20.5k / 17.7k / 14.9k -> 12.9k / 9.6k / 7.1k; reads tried with AGAIN allowed
     (parked tries plus first tries) 13.8k / 14.1k / 11.5k -> 4.3k / 1.4k / 1.7k, plus 3.0k / 1.4k / 2.0k shared polls.
   - SDK (patch 4, opt-in kernel option `lightIdle`, set by `uk-kernel.js`; `?lightidle=0` = the SDK's own path; tag `.b10`):
     one timer kept for the earliest idle deadline instead of a setTimeout (and an Atomics.waitAsync for 1-4 ms) set and
     cleared per idle wait. A kernel task switch still makes one Promise (a JSPI suspension needs one): not cut.
   - Counted on the page main thread, Wine steady phase, per 10 s [container-WebKit 26.6, test-only counter]: setTimeout
     ~55k -> ~6.6k; idle waits ~55k -> ~27k; new Promise ~300k -> ~250k; bridge messages ~25k -> ~22k. JSC's own count of the
     main heap's allocation over the whole hello-page run (GC log, one run each): 16.3 GB (#1078) -> 14.3 GB.
   - WebKit hello-page (see the PR): no proven change in max mappings or in runs that end with the page answering; the
     biggest allocator in JSC's GC log is not the main thread but the wineserver's x86 Worker (34-48 GB counted over the
     run, ~95 collections), and mappings jump at Wine's end, when its Workers end. Next lead: the x86 Workers' heaps.
