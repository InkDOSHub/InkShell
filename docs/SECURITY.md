# Security of InkShell

Version 1.0 beta 1. Last review: 2026-12-13 (code review of everything the page serves, plus a check run inside the Linux).
The first full review was SEC1 (2026-12-03, 13 findings); this one re-checks those and everything added since.

## Short answer

- **No backdoor found.** The page sends nothing about you anywhere: no analytics, no tracking, no third-party scripts (xterm.js is in `vendor/`). The only network traffic is what you start (`apk`, `curl`, `git`...) plus the program files the page loads from its own site.
- **No secret in the repository** (scanned for GitHub, AWS, Slack and private-key patterns; the relay token is made per visit and never stored in the code).
- **Linux runs inside the browser tab.** Root inside it has no password on purpose. A program inside cannot reach your device's files, other apps or other sites: only what the browser gives a web page, and only the files you hand it (Files, Mount, `get`).
- Two small findings (below, 1 and 2) were fixed in build 338. Neither let a web site or another person into your terminal.

## How to check it yourself

Inside InkShell (it reads, changes nothing):

```sh
curl -sLo seccheck https://raw.githubusercontent.com/Inkterminal/InkShell/main/bench/seccheck.sh; sh seccheck
```

It looks where a backdoor would hide and ends with `SECCHECK v1 ...: N WARN, M OK`:

| Check | What a problem would look like |
|---|---|
| programs listening for connections | a server you did not start (InkShell's own helper on `127.0.0.1:9417` is expected) |
| open outgoing connections | traffic you did not start |
| accounts | an empty password, a second account with root's id 0 |
| SSH keys, cron jobs, `ld.so.preload`, `LD_PRELOAD` | a way in, or code forced into every program |
| PATH folders | a folder anyone can write to |
| WebAssembly programs | a program file that is not the one the catalog's checksum named at install |
| `apk audit` | a system file of an Alpine package changed |

Result on a fresh start in CI (Chromium, build 337): `SECCHECK v1 aarch64: 0 WARN, 11 OK`.

## Relay token (decision, 26/12/2026)

| Question | Answer |
|---|---|
| Validity | 10 minutes from `POST /token` (a shorter `ttl` may be asked, minimum 5 s) |
| Reuse | yes, by design: the same token opens new sessions until it expires, so a reload or a reconnect needs no new Turnstile check |
| If it leaks | whoever has it can use the relay like the visitor, for at most 10 minutes, with the same limits (allowed ports, no private addresses, stream and traffic caps per session). It gives no access to the visitor's page, files or storage |
| Renewal | the page asks for a new token (one invisible Turnstile check) when the old one is near its end |
| Revocation | all tokens at once, by changing the `RELAY_HMAC` secret of the Worker (owner). Single tokens cannot be revoked: that needs per-token storage (Durable Objects/KV), not worth its cost for this risk |

## Threat model (SEC-THREAT, 27/12/2026)

**Assets:**
- the user's files: `/data` in OPFS or IndexedDB, the swap disk, files handed in with Files, Mount or `get`;
- the relay: `relay/worker.js` on the owner's Cloudflare account, and its free-plan request budget;
- the relay token: `exp.sig`, HMAC with `RELAY_HMAC`, at most 10 minutes.

Every "what holds it" below names the file or test that shows it.

| Attacker | Wants | Boundary | What holds it | Shown by |
|---|---|---|---|---|
| A page on another origin | the user's files, the terminal, the token | the browser's same-origin policy; since SEC6 the terminal has its own origin (`inkterminal.github.io`), separate from the other Hub apps | storage is per origin; the service worker answers only its own origin; COOP/COEP are set by `sw.js` (`cross-origin-embedder-policy: require-corp`, `sw.js:287`) | `sw.js`; SEC6 (#1004, #1010) |
| A page on another origin | the relay (a free open proxy) | the relay's Origin check plus the token | `ORIGINS` (`relay/worker.js:6`); a token only after a Turnstile check (`POST /token`), and the WebSocket needs `?t=` | `tests/r1-relay.mjs`: "foreign Origin refused", "R4 refuse: /token from a foreign Origin", "R4 refuse: production, ..." |
| A guest program (anything run inside the Linux) | the device's files, other sites' data, the page | the browser tab: the Linux is WebAssembly in a page, with no device access beyond what the page holds | only files the user hands in; `js` scripts run in their own Worker without the page, its storage or the token; `dl` has a host allowlist in the page Worker | "What was reviewed" below; `bench/seccheck.sh` |
| A guest program, or anyone with a token | internal services through our relay (SSRF: loopback, private ranges, cloud metadata) | `relay/worker.js` `open()` | locks: ports 80, 443, 22, 9418 only; TCP only; `normHost` (IDNA/URL; a host with `:` must be one IPv6 literal); `blockedHost` / `blockedV6` (private, loopback, link-local, CGNAT, multicast; the IPv4 inside mapped, compatible, NAT64 and 6to4 forms); DoH: every name is resolved first (A and AAAA, once per session), and a private address or no answer is refused; IP-pass: `connect()` and the public relays get the checked address, never the name | `tests/relay-fallback.mjs` (58 rows, layer named per case); `tests/relay-fuzz.mjs` (fixed seed, 20000 hosts, 6000 frames); `tests/r1-relay.mjs` (live refusals on wisp-ci) |
| The relay's users (one session) | to exhaust the relay or the plan | per-session caps | `MAX_OPENS` 300 per minute, `MAX_STREAMS` 64, `MAX_BYTES` 2 GiB, `SESSION_REQUESTS` 45 outgoing requests | `tests/relay-anura-back.mjs`; RELAY-LIMITS (#727) |
| Whoever holds a leaked token | the relay as that visitor | `TOKEN_TTL` 600 s (`relay/worker.js:49`) | the same limits as the visitor; no access to the page, files or storage | `tests/r1-relay.mjs` "R4 refuse: expired token (ttl 5 s, used after 7 s)"; "Relay token" above |
| The public relays (anura, mercurywork) | to read or change the user's traffic | none on our side: they see each stream they carry | TLS inside the stream for `https`/`git`/`ssh`; plain `http` (for example `apk` over http) is readable and changeable by them, but `apk` checks package signatures | `uk-relay.js` (`DEFAULT_RELAYS`, `NET_WAIT_MS`); `relay/worker.js` `publicRelays` |

**Inventory (SEC-INVENTORY):** `SERVED.sha256` lists the SHA-256 of every served file and of `relay/worker.js`; check it with `sha256sum -c SERVED.sha256`. CI (test.yml, `tools/check-versions.mjs` check 5) fails when a served file changes without the list.

**Open risks, said plainly:**
1. **anura and mercurywork are third parties that we can't audit.** Our relay hands them Cloudflare-hosted streams (a Worker can't reach those itself), by checked IP since #1011, and the page also uses them directly. What they log, and how they parse a host, is unknown. We did not probe them.
2. **The page often starts on anura directly, not through our relay.** If the relay check isn't done within `NET_WAIT_MS` (1.2 s), or the token fails (for example Turnstile error 600010 in a headless browser, seen 26/12), the guest's traffic goes straight to anura (`uk-relay.js:265`). Then none of our relay's locks, DoH or IP-pass apply. Only the browser and anura's own rules stand between a guest program and anura's network.
3. **Token reuse by design.** One token opens new sessions until it expires (at most 10 minutes). There's no per-token revocation; all tokens are revoked at once by changing `RELAY_HMAC` (owner).
4. **Was an internal service ever reached?** Before #1011 and #1016, some hosts (`127.0.0.1.nip.io`, `127.0.0.1:80`, `0:0:0:0:0:0:0:1`, ...) got past our locks and reached Cloudflare `connect()`, and after its refusal anura.
   - A local workerd refused all of them. Cloudflare's edge was not tested.
   - What anura did with them is unknown.
   - Production runs #1016 since 2026-12-27 (owner-approved deploy; served code sha256 `7deaaaec…`, the same bytes as `relay/worker.js` on main and as the `wisp-ci` code tested live). Rollback: the #1011 version is `1b2f2955` in Cloudflare's version list.
   - What the tests show, and what they don't:
     - Local tests show the lock works: relay-fallback 58/58 (each of the 4 classes, DoH AAAA long form included), relay-fuzz 11/11 on 6 seeds. The #1011 code fails 5 of the 11 fuzz checks (1843 private IPv6 spellings, 16 hosts with a port and 246 malformed hosts pass its locks).
     - Live tests show the code works on Cloudflare: r1-relay 54/54 on `wisp-ci` before the deploy, and 54/54 after it, with the production refusal rows (no, forged, garbage, CI or expired token; foreign Origin).
     - On `wisp-ci`, ONLY_HOSTS refuses the 4 classes too, so the live rows don't tell which layer refused.
     - We never tried to reach an internal service through Cloudflare's edge or anura. Whether one was ever reached before #1016 stays unknown.
5. **The engine and xterm.js are vendored and checked by checksum, not reviewed line by line** (see "Limits" below).

## What was reviewed (2026-12-13)

| Area | Result |
|---|---|
| Text from Linux shown in the page (monitor, files list, messages) | escaped, never HTML (SEC1 fix still in place: `monitor.js` `esc()`) |
| Terminal escape sequences a program can print | title changes unused; links open only on a tap, `http(s)` only, `noopener`; `open URL` asks first; `open FILE` / `get` only open the page's own Files panel or ask; pbcopy asks with one tap before it copies (finding 1, fixed) |
| Files viewed in a new tab | `.html` is served as plain text (SEC1 finding 3 fixed); known types go to InkDOS Hub viewers |
| Address options | `?wisp=` takes only `wss://` and shows a banner for a relay that is not ours (SEC3) |
| Service worker | answers only its own origin; caches only versioned files of its own origin |
| WebAssembly programs | each catalog file is checked against its SHA-256 before it runs (mirror stubs carry the sum, the page verifies the module) |
| `js` command | your script runs in its own Worker with no access to the page, its storage or the relay token |
| `dl URL` | host allowlist enforced in the page Worker (the Linux side only passes the address), no cookies, no referrer |
| Relay (`relay/worker.js`) | origin check, short-lived token after a Turnstile check (a bearer token: by design it can open several sessions until it expires, up to 10 min, so a page reload or reconnect needs no new Turnstile; no nonce, because that needs paid storage), TCP only, refuses private/loopback/link-local addresses and internal names, refuses mail ports (25, 465, 587), stream cap |
| Repository | no secrets; `main` protected by a ruleset (SEC2); workflows hardened (SEC5) |

## Method

This is how the review was done. Each step can be repeated from this repository, and the limits are listed below.

**1. List what the page runs.** Everything that reaches a visitor's browser:

- `index.html`, `app.js`, `app/`, `sw.js`
- `hub/`: the InkDOS Hub bar files (`barra.js/css`, `tema.js`, `catppuccin.css`, `icones.js`, `inkos-bridge.js`), copied from the Hub repository (MIT, same owner) since SEC6 (26/12/2026); before that they loaded from the Hub's `/assets/` and were outside this list
- `unkernel.js`, `uk-*.js`, `gcprobe.js`, `inkwasi*.js`, `wasi*.js`
- `js.js`, `js-modules.js`, `dl.js`, `monitor.js`, `mnt-*.js`, `inkvideo*.js`
- the files in `vendor/`
- the overlay scripts copied into Linux (`overlay/`)
- the relay (`relay/worker.js`)

The vendored engine (unkernel) and xterm.js were checked against their published versions (`tools/vendor-unkernel.sh` keeps their checksums). Their own code was not reviewed line by line.

**2. Search for the risky patterns** and read each hit in context:

```sh
git grep -nE "innerHTML|eval\(|new Function|importScripts|window\.open|location\.href *=" -- '*.js' '*.html' ':!vendor'
git grep -nE "addEventListener\('message'|onmessage *=|BroadcastChannel|registerOscHandler" -- '*.js' ':!vendor'
git grep -nE "<script src=\"http|<link[^>]*href=\"http" -- '*.html'
```

**3. Search for secrets** in the whole history of the default branch:

```sh
git log -p main -- . ':!vendor' ':!*.wasm' ':!*.tar' | grep -nE "(ghp_|github_pat_|AKIA|sk-[A-Za-z0-9]{20}|BEGIN (RSA|OPENSSH) PRIVATE|xox[bp]-)"
```

**4. Follow the data across each boundary.** Each boundary has a question:

| Boundary | Question |
|---|---|
| guest → page | Can text printed by a Linux program become HTML, a click or a download without the user? |
| address bar → page | Can a link set the relay or other options in a harmful way? |
| page → network | Which hosts are contacted, and which data goes there? |
| relay | Which destinations does it refuse? |

**5. Check inside Linux** with `bench/seccheck.sh` (described above), on a fresh start in CI and on a real device.

**6. Compare with the earlier review** (SEC1, 2026-12-03): is each finding still fixed, and is any new code affected?

**Limits.**
- This is a self-review by the project, helped by an AI coding agent. It is not an external audit.
- There was no fuzzing and no penetration test.
- The browser, the third-party backup relays and the Alpine packages are trusted as they are.
- We welcome independent reviews. Please report what you find (see below).

## Findings

| # | Level | Finding | Effect | Proposed fix |
|---|---|---|---|---|
| 1 | low-medium | **pbcopy escape (OSC 52) set the clipboard without asking** where the browser allows it (Chrome/Edge on a computer). Safari needed a tap, so there it already asked. | `cat` of a hostile text file could put a command in the clipboard ("pastejacking"); it runs only if you paste it yourself. | **fixed (build 338):** always one tap ("Copy N bytes to the clipboard?", with the start of the text); test `tests/term-open.mjs` checks nothing is copied before the tap |
| 2 | low | **BOOT-TRACE kept the last lines of the screen** (first ~90 s after a start) in the browser's localStorage and never deleted it. | Something printed right after a start stayed in this browser's storage of the site. | **fixed (build 338):** the trace is deleted when a start reaches the prompt (and an old one at the next load); kept only for a start that failed; `tests/term-open.mjs` checks it |
| 3 | info | `inkmenu` downloads and runs the InkDOS Hub menu (Python) from `hub.inkdos.workers.dev` over HTTPS when you type it. | Same trust as the page itself (same site and owner). | none (documented) |
| 4 | info | If our relay is unreachable, the backup relays are third-party (`anura.pro`, `mercurywork.shop`). Connections to Cloudflare-hosted hosts always go through one of them, also with our relay (a Worker cannot reach those hosts). | They see which hosts the Linux connects to and how much; HTTPS stays encrypted end to end; plain `http://` is readable by them. | choose "Off" or a relay of your own in Settings for sensitive work |
| 5 | info | InkShell shares its web origin with the other InkDOS Hub apps (SEC1 finding 4, ROADMAP SEC6). | A bug in another Hub app could read InkShell's browser storage. | **fixed** 26/12/2026 (SEC6): own origin `inkterminal.github.io`; relay ORIGINS and Turnstile updated |

Findings 1 and 2 were fixed as security repairs of the frozen beta (owner's OK, 13/12; PR #562).

## Reporting a problem

Open an issue at <https://github.com/Inkterminal/InkShell/issues>. For something that should not be public yet, use GitHub's private
vulnerability report (Security tab ▸ Report a vulnerability) if it is enabled, or open an issue that only asks for a contact.
