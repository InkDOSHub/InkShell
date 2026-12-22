# InkShell Wisp relay

`worker.js` is a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) v1 relay for Cloudflare Workers (MIT, own code).
It lets the page's guest Linux reach TCP hosts: the page opens a WebSocket, the Worker opens the real sockets with
`connect()` from `cloudflare:sockets`.

Protocol: CONNECT / DATA / CONTINUE / CLOSE. Flow control: the relay advertises 128 packets per stream and refills with
CONTINUE after every 16 completed writes. Binary messages are read as `ArrayBuffer` (a runtime that delivers `Blob` is
handled in order).

## Locks

- R4: and only with a valid relay token (`?t=`, see Token), else HTTP 401.
- Only WebSocket upgrades whose `Origin` is `https://hub.inkdos.workers.dev`, `https://inkdoshub.github.io`, `https://vfydr2m9wk-ops.github.io` (owner's test fork) or
  `http://localhost[:port]` (tests). Anything else gets HTTP 403.
- R3: only TCP ports 80, 443, 22 and 9418 are allowed (anything else CLOSE 0x48). Per WebSocket session, in memory only (no KV): at most 300 CONNECTs per minute (60 until RELAY-LIMITS 20/12) (fixed window, refused attempts count too; over = CLOSE 0x49) and 2 GB of DATA in both directions (over = every stream gets CLOSE 0x49, then the socket closes with code 1000). Counters only, nothing heavier per chunk.
- Refused (CLOSE 0x48): private, loopback, link-local, CGNAT and multicast IP literals, `localhost` and `.local`/`.internal`
  names, odd numeric spellings of an IPv4; ports 25, 465, 587 (and, since R3, every port not in the allowlist); UDP streams.
- At most 64 streams per WebSocket (16 until RELAY-LIMITS 20/12) (CLOSE 0x49); 8 MB queued per stream at most; 10 s connect timeout.
- A Worker cannot open sockets to Cloudflare-hosted hosts (R2): `connect()` fails at once for those, and only then that one stream
  is forwarded through the public relay `wss://anura.pro/` (see Fallback). Every lock above runs BEFORE `connect()` and so before
  any fallback; a fallback stream still counts in the 16-stream cap.

## Token (R4)

The Origin check can be forged by curl, so the WebSocket upgrade also needs `?t=<token>`; a missing, malformed, wrongly
signed or expired token gets HTTP 401 (after the Origin check, which still answers 403).

- `POST /token` (Origin must be one of the allowed ones; body `{"response": "<Turnstile response>"}` as `text/plain`, so no
  CORS preflight) -> siteverify with `TURNSTILE_SECRET` -> `{"token": "<exp>.<sig>", "exp": <unix s>}` with
  `sig = base64url(HMAC-SHA256(RELAY_HMAC, "wisp1:" + exp))`, valid 600 s (a shorter `ttl`, at least 5 s, may be asked; tests
  use it). Checked with `crypto.subtle.verify` (constant time). The token is not single-use and is only checked at the upgrade.
- Turnstile widget `inkshell-wisp`, mode invisible, domains `hub.inkdos.workers.dev`, `inkdoshub.github.io`, `vfydr2m9wk-ops.github.io` (owner's test fork InkShell-test, owner OK 7/12), `localhost`;
  public sitekey `0x4AAAAAAGeWfmyO-G3-w2yV` (in `unkernel.js`).
- Worker secrets (never in the repository): `TURNSTILE_SECRET` (the widget secret), `RELAY_HMAC` (48 random bytes, base64).
  Set with `PUT /accounts/{id}/workers/scripts/wisp/secrets` `{"name":..., "text":..., "type":"secret_text"}`. Rotating
  `RELAY_HMAC` only invalidates tokens younger than 10 min.
- Missing secrets = every upgrade 401 and `/token` 503 (fail closed); the page then uses anura.

### CI test Worker `wisp-ci`

`wss://wisp-ci.feitores-varanda-0a.workers.dev/` = the same `worker.js` with Cloudflare's documented always-pass Turnstile
test secret (`1x0000000000000000000000000000000AA`, any response passes) and its own random `RELAY_HMAC`. Because anyone can
get a token there, it has the plain-text binding `ONLY_HOSTS=dl-cdn.alpinelinux.org,www.cloudflare.com`: every other host is
refused (CLOSE 0x48) after all the normal locks, so it is useless as an open relay. `tests/r1-relay.mjs` runs the raw checks
and the page happy path (`?wisp=<wisp-ci>&tsk=1x00000000000000000000BB`, the always-pass invisible test sitekey; the page
accepts only Cloudflare's dummy sitekeys in `?tsk=`) there, and the token refusals against production. Deploy like `wisp`,
with metadata `"bindings":[{"type":"plain_text","name":"ONLY_HOSTS","text":"dl-cdn.alpinelinux.org,www.cloudflare.com"}]`.

## 50 connections per session (NET-DROP)

Measured on `wisp-ci` (22/12): a session opens 50 connections (25 to a Cloudflare-hosted host: the refused `connect()` and the
fallback count one each), then every new one gets CLOSE 0x42 for as long as the session lives. The numbers fit the free plan's limit
of 50 outgoing requests per Worker call. `MAX_OPENS` (300 per minute) is therefore not reached in practice. The page opens a new session before
that (`relaymux.js`); another client has to do the same.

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
PUT  /accounts/{id}/workers/scripts/wisp        multipart: metadata {"main_module":"worker.js","compatibility_date":"2026-10-01","keep_bindings":["secret_text"]} + worker.js (application/javascript+module)
POST /accounts/{id}/workers/scripts/wisp/subdomain   {"enabled":true}
```

URL: `wss://wisp.feitores-varanda-0a.workers.dev/`. Rollback: the R1 version is `git show b0d440f:relay/worker.js`; the R2 version is `git show origin/main:relay/worker.js` as of PR #278 (before R3); the R3 version (no token) is
`git show 78fbe87:relay/worker.js` (main before R4), deployed with the same PUT (the secrets stay, unused). Known limit: the free plan caps CPU time per request; test with
`tests/r1-relay.mjs` (workflow `r1-relay.yml`) after a change.
