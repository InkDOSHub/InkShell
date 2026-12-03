# InkShell Wisp relay

`worker.js` is a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) v1 relay for Cloudflare Workers (MIT, own code).
It lets the page's guest Linux reach TCP hosts: the page opens a WebSocket, the Worker opens the real sockets with
`connect()` from `cloudflare:sockets`.

Protocol: CONNECT / DATA / CONTINUE / CLOSE. Flow control: the relay advertises 128 packets per stream and refills with
CONTINUE after every 16 completed writes. Binary messages are read as `ArrayBuffer` (a runtime that delivers `Blob` is
handled in order).

## Locks

- Only WebSocket upgrades whose `Origin` is `https://hub.inkdos.workers.dev`, `https://inkdoshub.github.io` or
  `http://localhost[:port]` (tests). Anything else gets HTTP 403.
- R3: only TCP ports 80, 443, 22 and 9418 are allowed (anything else CLOSE 0x48). Per WebSocket session, in memory only (no KV): at most 60 CONNECTs per minute (fixed window, refused attempts count too; over = CLOSE 0x49) and 2 GB of DATA in both directions (over = every stream gets CLOSE 0x49, then the socket closes with code 1000). Counters only, nothing heavier per chunk.
- Refused (CLOSE 0x48): private, loopback, link-local, CGNAT and multicast IP literals, `localhost` and `.local`/`.internal`
  names, odd numeric spellings of an IPv4; ports 25, 465, 587 (and, since R3, every port not in the allowlist); UDP streams.
- At most 16 streams per WebSocket (CLOSE 0x49); 8 MB queued per stream at most; 10 s connect timeout.
- A Worker cannot open sockets to Cloudflare-hosted hosts (R2): `connect()` fails at once for those, and only then that one stream
  is forwarded through the public relay `wss://anura.pro/` (see Fallback). Every lock above runs BEFORE `connect()` and so before
  any fallback; a fallback stream still counts in the 16-stream cap.

## Fallback (R2)

For one stream whose `connect()` was refused, the Worker opens an outbound WebSocket to `https://anura.pro/` (`fetch` with
`Upgrade: websocket`, `Origin: https://inkdoshub.github.io`; anura accepted every Origin tried), sends CONNECT as stream 1 and
pipes DATA both ways (one anura WebSocket per fallback stream). Data the client sent before `connect()` answered is replayed.
anura's stream-0 CONTINUE means ready; the client gets its CONTINUE then and a refill after every 16 forwarded packets. anura's
CLOSE reason is passed to the client; if anura does not open or answer within 8 s the stream is CLOSEd with 0x43 (0x42 if the
WebSocket cannot be opened), so nothing hangs. Fallback streams run at anura's speed and trust anura with the plaintext of that
one stream (same as using anura as the relay).

## Deploy

Cloudflare REST API, on the owner's separate account (never the Hub's):

```
PUT  /accounts/{id}/workers/scripts/wisp        multipart: metadata {"main_module":"worker.js","compatibility_date":"2026-10-01"} + worker.js (application/javascript+module)
POST /accounts/{id}/workers/scripts/wisp/subdomain   {"enabled":true}
```

URL: `wss://wisp.feitores-varanda-0a.workers.dev/`. Rollback: the R1 version is `git show b0d440f:relay/worker.js`; the R2 version is `git show origin/main:relay/worker.js` as of PR #278 (before R3). Known limit: the free plan caps CPU time per request; test with
`tests/r1-relay.mjs` (workflow `r1-relay.yml`) after a change.
