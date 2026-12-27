# InkShell Wisp relay

`worker.js` is a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) v1 relay for Cloudflare Workers (MIT, own code).
It lets the page's guest Linux reach TCP hosts: the page opens a WebSocket, the Worker opens the real sockets with
`connect()` from `cloudflare:sockets`.

Protocol: CONNECT / DATA / CONTINUE / CLOSE. Flow control: the relay advertises 128 packets per stream and refills with
CONTINUE after every 16 completed writes. Binary messages are read as `ArrayBuffer` (a runtime that delivers `Blob` is
handled in order).

## Locks

- R4: and only with a valid relay token (`?t=`, see Token), else HTTP 401.
- Only WebSocket upgrades whose `Origin` is `https://hub.inkdos.workers.dev`, `https://inkdoshub.github.io`, `https://inkterminal.github.io` (the terminal's own origin, SEC6), `https://vfydr2m9wk-ops.github.io` (owner's test fork) or
  `http://localhost[:port]` (tests). Anything else gets HTTP 403.
- R3: only TCP ports 80, 443, 22 and 9418 are allowed (anything else CLOSE 0x48). Per WebSocket session, in memory only (no KV): at most 300 CONNECTs per minute (60 until RELAY-LIMITS 20/12) (fixed window, refused attempts count too; over = CLOSE 0x49) and 2 GB of DATA in both directions (over = every stream gets CLOSE 0x49, then the socket closes with code 1000). Counters only, nothing heavier per chunk.
- Refused (CLOSE 0x48): private, loopback, link-local, CGNAT and multicast IP literals, `localhost` and `.local`/`.internal`
  names, odd numeric spellings of an IPv4; ports 25, 465, 587 (and, since R3, every port not in the allowlist); UDP streams.
- SEC-DNS: every host is first read as a resolver reads it (IDNA and URL rules: `127。0。0。1` and fullwidth digits are 127.0.0.1;
  a host with `@`, `/`, `%` or spaces is refused). A name (not an IP literal) is then resolved over DNS-over-HTTPS (`cloudflare-dns.com`, A and AAAA, once per session,
  2 of the plan's 50 requests) and refused with CLOSE 0x48 when an address is private by the same checks or there is no answer, before
  `connect()` and before any public relay: a name like `127.0.0.1.nip.io` used to pass the text check, and on Cloudflare's refusal
  went to anura or mercurywork, which resolved it to their own loopback. The Worker opens those public relays with
  `Origin: https://inkterminal.github.io` (measured 26/12: both accept it; they accepted any Origin, even `evil.example`).
- SEC-FUZZ: a host with `:` must be one whole IPv6 literal (`127.0.0.1:80`, `localhost:22`, `[::1]:443` are refused) and is read
  in its short form; IPv6 is refused when loopback, unspecified, unique-local, link-local or multicast, or when it carries a private
  IPv4 (mapped, compatible, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`). DoH answers are read the same way. `tests/relay-fuzz.mjs` fuzzes
  hosts and Wisp frames with a fixed seed against an oracle of its own.
- Anti-rebinding: after the check, `connect()` and a public relay get the checked address (the first A, else AAAA), never the
  name, so a second lookup cannot answer differently. Plain TCP: TLS and its SNI travel inside the stream unchanged. A CNAME counts by
  the addresses it ends at.
- At most 64 streams per WebSocket (16 until RELAY-LIMITS 20/12) (CLOSE 0x49); 8 MB queued per stream at most; 10 s connect timeout.
- A Worker cannot open sockets to Cloudflare-hosted hosts (R2): `connect()` fails at once for those, and only then that one stream
  is forwarded through a public relay (see Fallback). Every lock above runs BEFORE `connect()` and so before
  any fallback; a fallback stream still counts in the 64-stream cap.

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

Measured on `wisp-ci` (22/12): a session opens 50 connections, then every new one gets CLOSE 0x42 for as long as the session lives.
The numbers fit the free plan's limit of 50 outgoing requests per Worker call. `MAX_OPENS` (300 per minute) is therefore not reached in
practice. The page opens a new session before that (`relaymux.js`); another client has to do the same. A Cloudflare-hosted host costs one
connection the first time (the refused `connect()`) and none after it; each WebSocket to a public relay costs one.

## Fallback (R2, RELAY-FALLBACK)

A Worker cannot open a socket to a Cloudflare-hosted host, by name, IPv4 or IPv6. Such a stream goes through a public Wisp relay. The
session remembers the host, so its next streams skip `connect()`.

Measured from a Worker (22/12):

| | anura (`anura.pro`) | mercurywork (`wisp.mercurywork.shop`) |
|---|---|---|
| New WebSockets accepted (more is better) | 7 of 24 | 24 of 24 |
| Long download (more is better) | 7 to 10 MB/s | 0.47 MB/s |
| Limit found | none | about 100 streams in a few seconds, then 0x49 for about 10 s |

- **One WebSocket per public relay for a whole session**, shared by all its streams. Until 22/12 each stream opened its own to anura, and
  most were refused: of 12 connections at once, 2 to 6 worked.
- **Choice:** anura when it is open. Otherwise a new stream asks both and waits up to 8 s for anura (as long as a relay may take to
  open), so mercurywork carries it only when anura errs or times out; it waits even when mercurywork is already open (NET-CF, owner
  26/12: mercurywork carries 0.48-0.60 MB/s per stream against anura's 17-22, run 51947912040, and a stream stays on the relay it
  starts on). A new try after a failure waits only 0.5 s. After a failed open or a lost link, anura is asked again after 0.3, 1, then
  every 2 s, at most 16 times in any rolling 60 s (the owner's estimate of what anura takes), and a new stream waits up to 8 s for a
  try that is not due yet (NET-REGRESS, owner 26/12: after 8 tries anura was asked only every 30 s and never after 16 in a session, so
  whole downloads rode mercurywork, 40 s per 20 MB on the iPad). No relay WebSocket is opened once the session has made 45 outgoing
  requests (`connect()` and relay WebSockets; the plan allows 50, and the page moves to a new session after 15-20 streams).
- **Leg packet:** a client that opens the relay with `?legs=1` (the page, `relaymux.js`) gets our own packet `[0xf0, stream id u32 LE,
  leg]` once per stream, when its first bytes arrive: 1 = direct (Worker `connect()`), 2 = anura, 3 = mercurywork. The page keeps it
  away from the engine, counts it (`__uk.info.relayLegs`) and the Network card says how many streams were slow. Without `?legs=1`
  nothing is sent, so other Wisp clients see plain Wisp.
- **New try:** a stream that is refused or closed before the server's first byte starts again on the other relay, after 0.4, 1, 3 and
  6 s. What the client sent is kept for that (64 KB at most). When the host itself is the problem, there is one new try only. After the
  server's first byte nothing is sent twice, and over plain HTTP only a GET or HEAD is.
- **Flow control:** a stream sends to the public relay only what that relay allows (its CONTINUE packets). The client gets its CONTINUE
  when the public relay is ready and one more after every 16 packets sent on.
- **Trust:** the public relay sees the host name and the bytes of that stream, as when the page uses it directly. HTTPS stays encrypted
  end to end.
- Test without network: `node tests/relay-fallback.mjs`.

## Deploy

Cloudflare REST API, on the owner's separate account (never the Hub's):

```
PUT  /accounts/{id}/workers/scripts/wisp        multipart: metadata {"main_module":"worker.js","compatibility_date":"2026-10-01","keep_bindings":["secret_text"]} + worker.js (application/javascript+module)
POST /accounts/{id}/workers/scripts/wisp/subdomain   {"enabled":true}
```

URL: `wss://wisp.feitores-varanda-0a.workers.dev/`. Rollback: the R1 version is `git show b0d440f:relay/worker.js`; the R2 version is `git show origin/main:relay/worker.js` as of PR #278 (before R3); the R3 version (no token) is
`git show 78fbe87:relay/worker.js` (main before R4), deployed with the same PUT (the secrets stay, unused). Known limit: the free plan caps CPU time per request; test with
`tests/r1-relay.mjs` (workflow `r1-relay.yml`) after a change.
