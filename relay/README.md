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
- Refused (CLOSE 0x48): private, loopback, link-local, CGNAT and multicast IP literals, `localhost` and `.local`/`.internal`
  names, odd numeric spellings of an IPv4; ports 25, 465, 587; UDP streams.
- At most 16 streams per WebSocket (CLOSE 0x49); 8 MB queued per stream at most; 10 s connect timeout.
- A Worker cannot open sockets to Cloudflare-hosted hosts; such a stream gets CLOSE 0x42 at once.

## Deploy

Cloudflare REST API, on the owner's separate account (never the Hub's):

```
PUT  /accounts/{id}/workers/scripts/wisp        multipart: metadata {"main_module":"worker.js","compatibility_date":"2026-10-01"} + worker.js (application/javascript+module)
POST /accounts/{id}/workers/scripts/wisp/subdomain   {"enabled":true}
```

URL: `wss://wisp.feitores-varanda-0a.workers.dev/`. Known limit: the free plan caps CPU time per request; test with
`tests/r1-relay.mjs` (workflow `r1-relay.yml`) after a change.
