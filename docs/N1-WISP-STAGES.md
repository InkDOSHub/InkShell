# N1: where the Wisp download path is slow

Item N1 (measure, 1 pt, week 5, 2 of 2 CI rounds). Owner symptom: downloads through the Wisp relay run at ~0.5-1 MB/s on iPad Safari
and leave ~3.7 B of garbage per byte in the WebKit heap (M16, `docs/M16-SDK-COPIES.md`).

Test: `tests/n1-wisp-stages.mjs` (`n1-wisp-stages.yml`, WebKit, 1 job, 32 MB, 1 rep, `?mem=384`). A local Wisp relay (node, 16 KB DATA
packets from memory) removes the internet; the same bytes are read at each layer, then once through the public relay
(`wisp.mercurywork.shop`, a real Alpine ISO). Instrumentation (core.mjs patched in memory by the test server only) sums the page
main-thread ms in the WebSocket handler (Wisp parse + TCP stack + frame build), in the NIC copy into guest RAM (+ `netRx.shift`) and in
the ACK/send path. All numbers [CI-WebKit 27.2] on a GitHub runner (fast CPU, datacenter network); WebKit on Linux is not iPad Safari,
so only the SHAPE (which stage, idle vs busy) transfers to the iPad, not the absolute MB/s.

## Measured (round 2, run 47005997307; "default" = swap disk on, as on the iPad; kernel instrumented in the page in both variants)

| stage | MB/s | wall ms/MB | page main-thread ms/MB (ws handler / NIC copy / ACK send) | anon heap growth |
|---|---|---|---|---|
| 1 page JS WebSocket <- local relay (no guest) | 237 | 7 | - | +38 MB (1.2 B/B) |
| 2 page JS WebSocket <- public relay (no guest) | 199 | 5 | - | +1 MB |
| 3 guest `wget` -> /dev/null, local relay (cold) | 53 | 19 | 0.25 / 0.25 / 3.0 | +92 MB (2.9 B/B) |
| 3b same again (warm) | 105 | 10 | 0.1 / 0.3 / 1.9 | +97 MB (3.0 B/B) |
| 3 with `?swap=0` (cold / warm) | 56 / 60 | 18 / 17 | 0.2 / 0.3 / 2.3 | +94 / +98 MB |
| 4 guest `wget` -> /tmp file, local relay | 40 | 25 | 0.2 / 0.3 / 2.5 | +97 MB |
| 8 guest `wget -O - \| head -c 32M \| wc -c`, PUBLIC relay | **1.24** | **805** | 1.4 / 0.25 / 1.4 | not read |
| 5, 7 writes to /root (data disk) | invalid | | | `Permission denied`: the test shell is not root there |

Public-relay guest run: 25.8 s for 32 MB, 533 WebSocket messages (~63 KB each), 23 219 frames into the guest. Main-thread time inside the
SDK for the whole run: handler 44 ms + NIC copy 8 ms + ACK send 44 ms = 0.4% of the wall time. The page was idle ~99.6% of the time:
about **48 ms of waiting per 64 KB message** (1.3 MB/s, the same order as the owner's 0.5-1 MB/s). The same relay and file, read by plain
page JS (stage 2), delivers 32 MB in 0.16 s, so the relay and the WebSocket are not slow by themselves.

## Reading

1. **Not CPU on the page main thread, not the WebSocket receive, not the NIC copy.** With the local relay the SDK's JS work is ~2-3.5 ms of
   19 ms per MB (mostly guest->host ACK frames: `wasm_driver_net_send` `u8().slice` + the TCP stack; the NIC copy and WebSocket handler are
   ~0.25 ms/MB each); the rest (~80%) is the guest kernel running (wasm). On this fast runner the whole local path reaches 53-105 MB/s.
2. **The slow case is waiting, only when data comes paced from the real relay**: same guest code, local relay 53-105 MB/s, public relay
   1.24 MB/s, with 99.6% of main-thread time idle. A pacing of ~48 ms per message looks like a round trip or timer per window, not work.
   Candidates, NOT separated by this run: (a) a window/ACK stall in the SDK TCP toward the guest (delayed ACK of the guest, `lastWnd`,
   sendq/`SNDBUF_HIGH`) that only shows when data arrives slowly; (b) the relay or the guest request (the public stage used a 3-process guest
   pipe `wget | head | wc`, the local stages wrote straight to /dev/null; pipes inside the guest are slow, M17), (c) relay-side per-stream
   buffering.  The data does not tell (a) from (b); this is the open question.
3. **Garbage per byte**: guest download leaves 2.9-3.0 B/B in the web process (M16: 3.7); a plain page JS WebSocket alone leaves 1.2 B/B
   (the browser's ArrayBuffers; WebKit keeps ~1 B per allocated byte), so ~1.8 B/B is added by the SDK path (frames, TCP queue). Matches M16.
4. **Disk write**: not measured (permission). /tmp (tmpfs in guest RAM) costs ~+6-15 ms/MB over /dev/null (stage 4 vs 3b), i.e. guest memory writes
   are visible but small next to the stall.

## Next (1 pt, measure): which side of the 48 ms

Same `wget -> /dev/null` on the public relay (no pipe), record per WebSocket message its arrival time and per guest ACK its send time, and
the gap histogram: gaps before the next relay message with the guest idle = relay/Wisp (credit, per-stream buffering); gaps right after the
guest window fills = SDK/guest TCP. Also write test files as the right user (`/home/<user>` or `su`) for the disk stage.
