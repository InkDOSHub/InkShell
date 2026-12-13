# Security of InkShell

Version 1.0 beta 1. Last review: 2026-12-13 (code review of everything the page serves, plus a check run inside the Linux).
The first full review was SEC1 (2026-12-03, 13 findings); this one re-checks those and everything added since.

## Short answer

- **No backdoor found.** The page sends nothing about you anywhere: no analytics, no tracking, no third-party scripts (xterm.js is in `vendor/`). The only network traffic is what you start (`apk`, `curl`, `git`...) plus the program files the page loads from its own site.
- **No secret in the repository** (scanned for GitHub, AWS, Slack and private-key patterns; the relay token is made per visit and never stored in the code).
- **Linux runs inside the browser tab.** Root inside it has no password on purpose. A program inside cannot reach your device's files, other apps or other sites: only what the browser gives a web page, and only the files you hand it (Files, Mount, `get`).
- Two small findings to fix (below, 1 and 2). Neither lets a web site or another person into your terminal.

## How to check it yourself

Inside InkShell (it reads, changes nothing):

```sh
curl -sLo seccheck https://raw.githubusercontent.com/InkDOSHub/InkShell/main/bench/seccheck.sh; sh seccheck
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

## What was reviewed (2026-12-13)

| Area | Result |
|---|---|
| Text from Linux shown in the page (monitor, files list, messages) | escaped, never HTML (SEC1 fix still in place: `monitor.js` `esc()`) |
| Terminal escape sequences a program can print | title changes unused; links open only on a tap, `http(s)` only, `noopener`; `open URL` asks first; `open FILE` / `get` only open the page's own Files panel or ask; pbcopy: see finding 1 |
| Files viewed in a new tab | `.html` is served as plain text (SEC1 finding 3 fixed); known types go to InkDOS Hub viewers |
| Address options | `?wisp=` takes only `wss://` and shows a banner for a relay that is not ours (SEC3) |
| Service worker | answers only its own origin; caches only versioned files of its own origin |
| WebAssembly programs | each catalog file is checked against its SHA-256 before it runs (mirror stubs carry the sum, the page verifies the module) |
| `js` command | your script runs in its own Worker with no access to the page, its storage or the relay token |
| `dl URL` | host allowlist enforced in the page Worker (the Linux side only passes the address), no cookies, no referrer |
| Relay (`relay/worker.js`) | origin check, short-lived token after a Turnstile check, TCP only, refuses private/loopback/link-local addresses and internal names, refuses mail ports (25, 465, 587), stream cap |
| Repository | no secrets; `main` protected by a ruleset (SEC2); workflows hardened (SEC5) |

## Method

This is how the review was done. Each step can be repeated from this repository, and the limits are listed below.

**1. List what the page runs.** Everything that reaches a visitor's browser:

- `index.html`, `app.js`, `sw.js`
- `unkernel.js`, `gcprobe.js`, `inkwasi*.js`, `wasi*.js`
- `js.js`, `dl.js`, `monitor.js`, `mnt-fs.js`, `inkvideo.js`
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
| 1 | low-medium | **pbcopy escape (OSC 52) sets the clipboard without asking** where the browser allows it (Chrome/Edge on a computer). Safari needs a tap, so there it already asks. | `cat` of a hostile text file could put a command in the clipboard ("pastejacking"); it runs only if you paste it yourself. | always ask with one tap ("Copy N bytes from the terminal?") |
| 2 | low | **BOOT-TRACE keeps the last lines of the screen** (first ~90 s after a start) in the browser's localStorage and never deletes it. | Something printed right after a start stays in this browser's storage of the site. | keep the trace only when a start fails; delete it after a good start |
| 3 | info | `inkmenu` downloads and runs the InkDOS Hub menu (Python) from `hub.inkdos.workers.dev` over HTTPS when you type it. | Same trust as the page itself (same site and owner). | none (documented) |
| 4 | info | If our relay is unreachable, the backup relays are third-party (`anura.pro`, `mercurywork.shop`). | They see which hosts the Linux connects to and how much; HTTPS stays encrypted end to end; plain `http://` is readable by them. | choose "Off" or a relay of your own in Settings for sensitive work |
| 5 | info | InkShell shares its web origin with the other InkDOS Hub apps (SEC1 finding 4, ROADMAP SEC6). | A bug in another Hub app could read InkShell's browser storage. | SEC6: InkShell on its own origin (after the beta) |

Findings 1 and 2 are small page changes. The beta is frozen, so they wait for the owner's OK as fixes.

## Reporting a problem

Open an issue at <https://github.com/InkDOSHub/InkShell/issues>. For something that should not be public yet, use GitHub's private
vulnerability report (Security tab ▸ Report a vulnerability) if it is enabled, or open an issue that only asks for a contact.
