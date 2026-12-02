# Claude Code in the terminal (item C1, measured 2026-12-01)

Owner question (30/11): can the terminal install and run Claude Code completely? Test: `tests/c1-claude-code.mjs` + `.github/workflows/c1-claude-code.yml` (unkernel engine = the default engine; Node 24 + JSPI in GitHub Actions; guest 3072 MiB and 1024 MiB; 2 CI rounds, the cap). No API key anywhere; only `--version` and `--help` were run.

## Result [CI-Node, unkernel 0.2.0-261127-3b71fa5]

**Installs and starts: yes, by 3 routes, in both guest sizes (1024 and 3072 MiB), no OOM, no crash.** `claude --version` prints `2.1.333 (Claude Code)`; `claude --help` prints the usage. Not tested (needs a key or a UI, by rule): a real conversation, login, the interactive screen.

Guest: Alpine 3.24.4, kernel 7.3.4 **aarch64** (musl), 1 core. So the x86 path (`apk add --x86`) does not apply on unkernel: native Alpine packages are aarch64 and Claude Code ships `linux-arm64-musl`.

| Route | Commands | Time (1024 MiB guest) | Result |
|---|---|---|---|
| A. image wrapper | `claude --version` (the guest image has wrappers in `/usr/lib/kw/bin`: `claude`, `node`, `npm`, `npx`, `bun`, `uv`, `opencode`...) | 10-12 s the first time | wrapper does `apk add zstd`, downloads `downloads.claude.ai/claude-code-releases/2.1.333/linux-arm64-musl/claude.zst`, installs `~/.local/bin/claude` (385 MB), runs: **works** |
| B. npm | `apk add nodejs` (node v24.22.3 from Alpine, 3.6 s) then `npm i -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code` (~75 s, mostly the 43-53 s download of the large `@anthropic-ai/claude-code-linux-arm64-musl` package) then `claude --version` 4 s, `--help` 7.5 s | ~90 s | **works** (npm 11.20, installs the native arm64-musl binary as `claude.exe` under `lib/node_modules`; `engines: node >= 22` is met by Alpine's node 24) |
| C. native installer | `curl -fsSL https://claude.ai/install.sh -o install.sh; bash install.sh` | 79 s | **works** after `apk add bash curl` (round 1 failed only with `sh: bash: not found`) |

Whole script (all routes, 12 steps): 215 s at 1024 MiB, 224 s at 3072 MiB. Peak guest memory stayed under the limit (page cache filled to 971 of 998 MiB at 1024 MiB and was dropped; no `oom`/`killed process` in dmesg). Disk: the native binary is 385 MB (`~/.local/share/claude` 367 MB); `/` showed 1212 MB used of 4008 MB after route A + B (the guest root is the 4 GB overlay).

## Where it does NOT work / traps

- `apk add npm` and `apk add ripgrep` fail ("no such package": the guest has only Alpine `main`, no `community`). `nodejs` alone is enough: `npm` comes through the image wrapper (it installs node 26.13.1 from unofficial-builds.nodejs.org on first use, 15 s) or with `apk add nodejs` + the wrapper. One failing name makes the whole `apk add` fail (round 1: nothing was installed, then `apk add` was split per package).
- npm 11 does not run the package `postinstall` unless allowed: use `--allow-scripts=@anthropic-ai/claude-code` (without it npm only warns; whether the binary then still runs was not tested).
- Two `node`s: `/usr/bin/node` (Alpine, v24) and the wrapper's v26 under `~/.local`. `command -v claude` after `npm i -g` finds the wrapper first (`/usr/lib/kw/bin`, then `~/.local/bin`), not the npm one; use `$(npm prefix -g)/bin/claude` to run the npm one.
- Set `DISABLE_AUTOUPDATER=1`; ripgrep is not in the repo: `USE_BUILTIN_RIPGREP=0` was set in the test but the built-in one was not exercised (no search run).

## What this test does not cover (the InkShell page differs)

1. **Network**: the CI guest uses host sockets (`directBackend()`), the page goes through the Wisp relay (public relay, Cloudflare hosts refused through the Hub relay, 403 without a User-Agent: see GERENTE section 9). Downloads of several hundred MB through the relay and through the page's memory (M11: network garbage in the WebKit heap, ~3.5 B per byte) are NOT measured: on an iPad the peak could exceed the ~700 MB goal (or the tab's limit) during `npm i` / the first `claude`. Next step if the owner wants a real answer on the device: run route A in the page (Settings: Internet on, memory 1024) and read the peak PSS [CI-WebKit] or on the iPad.
2. **Disk**: the page's data disk (Settings "Disk", >= 8 GB, IndexedDB) vs the 4 GB overlay root used here; 385 MB binary + the npm cache fit, but IndexedDB write cost is not measured.
3. **Using it** needs an API key or login (browser opens for OAuth: the terminal cannot open it except through the clickable link UI1) and `https://api.anthropic.com` through the relay; the interactive screen (Ink/TUI) on xterm.js is untested.
4. Speed: the binary is aarch64 JIT-emulated by the unkernel engine; `--version` 0.1-0.2 s warm, 4 s cold. A real prompt loop was not timed.

## Next (not done; needs the owner's OK and a key held by the owner)

- C2 (1-2 pts): the same route A inside the page test (Chromium + WebKit), peak PSS and time with the relay; then a real `claude -p "say ok"` on the owner's device with the owner's own key typed in the terminal (never stored in the repo or CI).

## C2 real Safari (item C2, measured 2026-12-02, round 1 of 2)

Question (owner): the complete version, install to run, always in a Safari engine. Test: `tests/c2-claude-code-safari.mjs` + `.github/workflows/c2-claude-code-safari.yml`: real Safari 27.2 on a macOS runner (safaridriver), the InkShell page from the branch (= main), `?engine=unkernel&mem=384&swap=1&swapgb=4` (S3: swap disk 4096 MB in OPFS + zram), internet through the page's public Wisp relay, commands typed in the page terminal. No API key anywhere.

**Result [CI-Safari-macOS]: everything works, no crash, no reload.** Total 656 s. RSS = WebContent RSS peak during the step, fp = `footprint` peak (physical footprint, what iOS counts), both in MB.

| Step | rc | Time | RSS peak | fp peak | Guest swap used | Storage used after |
|---|---|---|---|---|---|---|
| net check (wget example.com) | 0 | 3 s | 613 | 326 | 0 | 133 MB |
| `apk add nodejs` | 0 | 46 s | 957 | 596 | 0 | 199 MB |
| npm (via the image wrapper, node 26 download; `apk add npm` is not in main) | 0 | 136 s | 1221 | 607 | 0 | 444 MB |
| `npm i -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code` | 0 | 364 s | 1508 | 777 | 0 | 1013 MB |
| `claude --version` (2.1.333 at C1; 2.1.334 now) | 0 | 5 s | 1543 | 683 | 0 | 1013 MB |
| `claude --help` | 0 | 7 s | 1628 | 660 | 0 | 1014 MB |
| `claude` interactive, no key, until the first screen | 0 | 15 s | 1649 | 722 | n/a | 1014 MB |

Quota 78643 MB, 0 MB used before; swap 4096 MB (OPFS) + zram. First screen: "Welcome to Claude Code v2.1.334" with the logo (theme/login prompt follows); text captured from xterm.js.

Findings:
- Footprint peak 777 MB (during `npm i`, the 385 MB binary download + write) stays under the ~1000 MB page limit seen in T4; RSS peak 1649 MB is higher but RSS is not what iOS counts. The guest swap was never used (guest page cache absorbed it), so the swap disk did not matter here.
- Slowest part: `npm i` 364 s (download through the Wisp relay + IndexedDB/OPFS writes) and the npm wrapper's node download 136 s; the whole install is about 9 min. C1 on host sockets took ~90 s for the same: the relay + page is about 4x slower.
- Storage: 1 GB used after the install.
- Not clean: after the two Ctrl+C the marker command `echo BACK21` was not seen within 60 s (`shell not back after Ctrl+C`): claude was probably still running or the TUI needed another key to exit. Not investigated (no second round; measurement only).
- Not covered: login/conversation (needs a key by rule), iPad hardware (macOS Safari has far more RAM than an iPad; the footprint is the number to compare).
