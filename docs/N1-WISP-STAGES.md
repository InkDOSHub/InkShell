# N1: where the Wisp download path is slow

Item N1 (measure, 1 pt, week 5). Owner symptom: downloads through the Wisp relay run at ~0.5-1 MB/s on iPad Safari and leave
~3.7 B of garbage per byte in the WebKit heap (M16, `docs/M16-SDK-COPIES.md`).

Test: `tests/n1-wisp-stages.mjs` (`n1-wisp-stages.yml`, WebKit, 1 job, 32 MB, 1 rep). A local Wisp relay (node) serves the file from memory,
so the internet drops out; the same bytes are read at each layer, then once through the public relay. Instrumentation (core.mjs served
patched by the test server only) sums the main-thread ms in the WebSocket handler (Wisp parse + TCP stack + frame build), in the NIC
copy into guest RAM and in the ACK send path.

Results: pending (CI round 1).
