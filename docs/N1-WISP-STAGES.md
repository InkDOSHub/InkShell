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

## N1b: which side of the wait (2 of 2 CI rounds, runs 47006923746 + 47007122888)

Test: `tests/n1b-wisp-gaps.mjs` (`n1b-wisp-gaps.yml`). Same instrumentation as N1 plus a log of every WebSocket message arrival time
and every guest TCP packet (time, ack number, advertised window). Public relay, [CI-WebKit 27.2], 1 rep. Round 1 only fixed the test (a
`Range` header makes busybox wget fail with "Partial Content"; the Range control stages returned 0 bytes); round 2 numbers:

| measure | value |
|---|---|
| guest `wget -O /dev/null` (no pipe, no Range, 30 s cap) | 18 MB in 30.3 s = **0.6 MB/s** (rc 143 = the cap) |
| WebSocket messages | 298 (~62 KB each); gap median **131 ms**, p90 135, max 141; 231 gaps > 20 ms = 99% of the time |
| SDK work on the page main thread | handler 55 + NIC copy 4 + ACK 13 ms in 30 s (page idle 99.8%) |
| guest receive window in its packets | min 497 B, median 10.5 KB, **zero-window packets: 0**; 977 guest packets |
| next message after the last guest packet (per gap) | median 0 ms (guest ACKs arrive WITH the message, not before it) |
| disk: sync after a 10 MB wget to `$HOME` | 253 ms; `dd` 32 MB + sync = 41 MB/s; `dd` to /tmp (tmpfs) 126 MB/s |
| page JS WebSocket control on the public relay (R1/R2) | failed both times (0 bytes, no error): control missing |

Reading:
- The arrival gap is a near-constant **131 ms per 62 KB message** (0.47 MB/s): timer-like, not load-like. The guest never closed its window
  (0 zero-window packets), the guest TCP stack and ACKs are not what waits, and the client sends the relay nothing but the request (Wisp
  has no download credit in this SDK: `pause()/resume()` are no-ops on the Wisp stream). So the pacing is set **upstream of the page: in the
  relay or its connection to the CDN** (a per-stream rate cap of about 0.5 MB/s fits the owner's 0.5-1 MB/s and the N1 1.24 MB/s run).
- Not the culprit: page main thread (0.2% busy), WebSocket receive in the browser, SDK Wisp/TCP code, NIC copy, guest TCP window/ACK, guest
  pipes (no pipe here), disk (41 MB/s, 80x faster than the download).
- Caveat, stated plainly: the control that would prove "the same relay is fast for page JS right now" failed in this run (in N1 round 2
  the same relay gave page JS 199 MB/s for a Range request of the same ISO, so a per-stream cap is not the whole story: that request may have been
  CDN-cached or a different relay path). Confidence: relay/upstream pacing is the single remaining layer, medium confidence; one more run
  with a working control (and a second relay) would make it firm.
- Suggested N2: relay speed probe at boot (1 MB over each relay, pick the fastest) plus parallel Range streams for big catalog files in `apk`
  (curl/`wget` 4 streams); 2 pts, est. up to 4x if the cap is per stream [ESTIMADO].

## N1 correction and N2 (relay choice)

**Correction to N1:** the page-JS "control" stages (199-237 MB/s) opened the Wisp stream with type byte 0 (invalid; TCP is 1), so the relay closed it at
once and the MB/s was bogus. Redone with type 1 (node 22 WebSocket on a dev machine, same code as the page): the public relay
`wisp.mercurywork.shop` gives **0.46 MB/s per WebSocket**, the same for 1 stream or 4 streams on that socket (aggregate 0.45), and 4 separate
WebSockets scale linearly (0.93 / 1.86 MB/s for 2 / 4). So the cap is per WebSocket connection at the relay, not the page, SDK or guest.
`wss://anura.pro/` gave 1.5 MB/s for one stream and did not cap 4 streams (4 MB/s aggregate) from the same machine; `wisp.run`, `wisp.rhw.one`
and the Hub relay did not answer.

N2 built `wisp-probe.js` (probe each relay with ~1 MB of plain HTTP, 2.5 s box, 1 h localStorage cache, fallback = current relay unless a
candidate is 1.5x faster; `unkernel.js` awaits it where the network spec is built, `?wisp=` still wins). Gain test `tests/n2-gain.mjs`
(`n2-wisp-fast.yml`, [CI-WebKit 27.2], 1 rep, guest `wget -O /dev/null` of an Alpine ISO, 30 s cap):

| run | MB/s | relay |
|---|---|---|
| BEFORE (`?wisp=` old relay, no probe) | 0.57 (17.3 MB) | mercurywork |
| AFTER (default, probe) | 0.59 (17.7 MB) | mercurywork kept: probe on the runner read anura 0.93 vs mercurywork 0.85 MB/s, under the 1.5x rule |

**No gain on the CI runner, so no merge.** The relay speeds are network-dependent: from the dev machine anura was 3x faster, from the GitHub
runner they are alike (and the 1 MB probe itself is TCP-ramp limited). The page-JS control in the WebKit page returned 0 bytes in all 6 runs (timeout;
cause not found, 4 of 4 CI rounds used), so it is not a CI datum. Parallel Range was not built: catalog/apk downloads run in the guest (CORS blocks a
page fetch, M11b), and a single guest wget is one TCP stream on one WebSocket. The real general lever is the per-WebSocket cap: a vendor patch giving each
guest TCP connection (or each pair of connections) its own WebSocket would multiply the rate for npm/apk with several connections, not for a single big wget.
`downloads.claude.ai` serves Range (206, GCS, `accept-ranges: bytes`; `claude.zst` 140 MB, the 385 MB is after unzstd). The `claude` wrapper lives in the
guest image (`/usr/lib/kw/bin/claude`, inside `vendor/unkernel/alpine.erofs`), not in this repo: the reuse-the-installed-binary change (b) needs the wrapper
source (or an overlay shadow in `/usr/local/bin` placed before it in PATH) and was not done.
