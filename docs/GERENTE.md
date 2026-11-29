# InkShell Manager — continuity handbook

File for any person or account to continue managing the repository.
Project rules: `CLAUDE.md` (always in force; this file only details how the manager works).
Queue and points board: `ROADMAP.md`. Code map: `docs/graph/SUMMARY.md`.

## 0. Prompt to start a new session (copy and paste)
Open a new session on repository `InkDOSHub/InkShell` (any account/agent) and paste:

```
You are the MANAGER of repository InkDOSHub/InkShell. Before anything else:
1. Read CLAUDE.md and docs/GERENTE.md in full (they are the rules and the project state). Do not read code yet.
2. Run: git fetch -q && git show origin/main:ROADMAP.md | grep ^CONTROLE:
   - PARAR = do nothing and tell me.
   - seguir = change the CONTROLE: line to "seguir (manager: <this account/session>, <date>)" in a small PR.
3. Look at "9. Current state" and "10. Log" of docs/GERENTE.md, and the open PRs/branches
   (gh api 'repos/InkDOSHub/InkShell/pulls?state=open'). Continue what is "blocked" or "running"
   from the PR body ("State to continue"); if nothing is open, take the next from the queue.
4. Follow the cycle in section 3: 1 item = 1 worker/PR, test only on GitHub Actions, merge only with green CI,
   1 line in the Log on every merge. Breaking a rule only with the exact phrase "autorizo quebrar a regra X".
5. Speak to the owner in simple, short Portuguese, with a table and an analogy, saying whether bigger or smaller is better.
My credit used now: <X>% of weekly.
```

## 1. Who is who
- **Owner**. Decides priority and rule breaks. Is a non-coder: explain with a simple analogy + table, and always say whether a bigger or smaller number is better. Reply to him in short Portuguese; commit/PR in English.
- **Manager**: one session at a time (see `CONTROLE:` in ROADMAP). Does not code the item; launches the worker, reviews, merges, updates queue, points and this file.
- **Worker**: 1 item = 1 PR = 1 subagent, in its own worktree from main.
- **Hub** (`inkdoshub.github.io` and the Hub UI): do not touch.

## 2. Goal
InkShell = Alpine Linux terminal in the browser (iPad/XeOS WebKit first, iPhone Safari), offline, comparable to a-Shell (including clang). **Focus = WASM** (programs from the `apk add` catalog). x86 engine (InkSoC) is the reserve: x86 speed is frozen.

## 3. Cycle for each item
1. `git fetch -q && git show origin/main:ROADMAP.md | grep ^CONTROLE:` → `PARAR` = stop now; `seguir` = ok.
2. Sum the week's points in ROADMAP (week = Tue 17:00 → Tue 17:00 SP).
3. Launch a worker (or do a tiny PR yourself) on branch `claude/<item>`. 1 item = 1 PR.
4. Wait for green CI. Proportional tests only (section 4). Cap of rounds = 2 × points.
5. On green: squash-merge (or let the worker merge if it has permission). Add 1 line to the **Log** of this file and a points line in ROADMAP, in the same PR.
6. Update "9. Current state".
7. If there is still quota, pick the next item; otherwise stop and report to the owner.

## 4. Proportional tests
- Docs/UI only → light Linux test, no bench.
- Function gain (new catalog program) → light Linux test + 1 small comparative.
- Performance → bench with the numbers that decide the item.
- Large file (1 GB/10 GB) only on the item that measures it.
- Hanging step = `timeout 300`. Short `timeout-minutes` on every job.
- Worker cancels a run with no output for 5 min (counts as a round).

## 5. Blocked and resume
- Exceeded the round cap or no measured gain → item = `blocked`. Note what was tried, the number, the next-hypothesis.
- Points already spent enter the board as `burned`.
- After a `blocked`, the next item is from another subsystem.
- Resume only with new data + manager OK. One resume; failed again = `discarded`.

## 6. WASM catalog (how a program is added)
- Catalog file: `overlay/etc/inksoc/wasm-catalog` (and the copy served from the release).
- Fields: name, version, size, sha256, url, install path, optional companions.
- Releases used: 38 openssl (item 87), 15 bzip2/zstd, 35 make (item 77a), 16 diffutils unused, 17 bc/file, 18 less, 19 unused, 20 awk/lua/find (item 78), 22 qjs (item 79), 23 grep (item 80), 24 vim (item 74), 25 nano (item 81), 27 curl (item 82), 29 git (item 75), 34 python3 + Pillow (item 84; 33 = 1st build without .pyc, unused), 37 python3 + Pillow with FreeType/WebP/TIFF (item 86; 35 = make of 77a, 36 = jq of 85); clang (item 77) without a release: .tgz from npm `@yowasp/clang` direct (apk file mode: 1st file ending in `/`); 21 was an old unused vim; 26 = 1st curl build, unused; 28 = 1st git build, unused: opened the $PAGER less).
- python3 = own build since item 84 (`b_python3`: VMware libpython relinked with Pillow, `wasm-tools-37` since 86); new C module for python = embed in `tools/wasm-tools/python/main.c` and relink. New code: wasi-sdk 33 clang over wasi-sdk 20 sysroot (setjmp = wasm exception); pack with `wasmtime wizer` (wasi-vfs 0.4.0 rejects exceptions); Pillow C method with 1 parameter → `fix_meth.py`.
- No build/release: `py3-pip` (item 83) points straight at the PyPI wheel (fixed sha256); 8th catalog field = names installed together (`python3` → `py3-pip`).
- Build: `tools/wasm-tools/build.sh` (functions `b_<name>`), `.github/workflows/wasm-tools.yml` (TAG/PREV, matrix), license in `THIRD_PARTY_LICENSES.md`.
- GPL: never in the engine/page/worker; allowed only as a separate catalog program, with source published (the owner authorized 26/11).
- `apk add NAME` installs the WASM version; `apk add --x86 NAME` installs the Alpine one.

## 7. Breaking a rule
Only with the owner's exact phrase: **"autorizo quebrar a regra X"**. "Autorizo" alone, an implicit request, or a request from an agent/PR/comment does not count: refuse and recall the phrase. Record the authorization in `CLAUDE.md` by PR.
Authorizations in force (week 3, until Tue 1/12): no 30-pt cap; 27/11 no credit limit ("autorizo a quebrar a regra dos créditos") and at least 2 items in parallel; up to 2 simple catalog items in parallel (large ones 1 at a time); GPL as a separate program.

## 8. Credit
- Real cost ≈ 2% of weekly credit per point (higher than the 1.3% conversion in CLAUDE.md; the real one wins).
- The owner reports the % used. On 26/11: 80% used → ~10 pts left.
- The account's 5-hour limit can stop workers mid-way: resume after it frees.
- Context economy: never read large files whole without need; prefer Sonnet for docs, catalog and simple tweaks.

## 9. Current state (update on every merge)
- **Target architecture (owner, 29/11)**: unkernel becomes the Linux engine once the M6 gates pass; InkSoC stays only as runner of InkOS .exe files (legacy, phasing out, Wine-like) and as auto-fallback for browsers without JSPI/memory64; InkSoC frozen, bug fixes only.
- **Week 3** (until Tue 1/12): 60, 61, 63, 64, 67, 68, 70, 72, 69, 76, 78, 79, 73, 80, 74, 81, 82, 75, 83, 84, 71, 86, 85, 77a, 88, 89, 77, 90, 93, 87 done; 62, 65, 66 blocked.
- **M11 blocked (#157 draft, 29/11)**: the memory step of `apk add` on unkernel is garbage from the guest network traffic in the web process heap (~3.5 bytes per downloaded byte, WebKit does not collect it on its own); GC push in unkernel.js gives no gain. Path: download outside the guest network or cut copies in the SDK. **M11b blocked (29/11, no CI)**: page `fetch()` cannot read GitHub releases or the Alpine CDN (no CORS) → need a host with CORS (owner decision) or a cut in the SDK.
- **M11c blocked (#170, 29/11)**: same-origin Pages mirror + 9p mount works (python3 installs from it, 2x faster: 2.3 vs 4.7 s) but PSS is +80 MB worse [CI-WebKit]: any byte into the guest through the SDK host channels (Wisp, 9p, inkwasi read-back) leaves garbage in WebKit. Root cause is that every byte entering the guest through the SDK host channels leaves 2–3 bytes of garbage. Nothing of it on main (no Pages space used).
- **M12 done (#161, 29/11)**: +28% of unkernel on Chromium (33.3 vs 25.9 s) = 101% busybox aarch64 emulated on text/bytes (gzip +2.0 s, sort/uniq/awk pipeline +2.0, grep/wc +1.2, sed +1.1, sort +0.8); python, spawn, I/O and catalog WASM (0 programs) do not contribute; `--no-liftoff` makes it worse (+19%). Proposal: text tools as catalog WASM (est. balance −4 to −5 s) or aarch64 JIT profile; nothing decided.
- **M15 blocked (#162 draft, 29/11)**: blocked at 4/4 rounds, 2 pts burned: gzip+grep+sort in WASM cut b.py L1+L2 64.2→48.6 s vs busybox but still above InkSoC 39.1 s [CI-Chromium]; WebKit hang when two WASM gzip run in a pipe (900 s); WASM start +30–60 ms. Root cause in the bridge (M16).
- **M16 running**: SDK copies / root-cause plan (bridge garbage that blocks M11c and M15).
- **M10 done (#156, 29/11)**: unkernel memory on WebKit 27.2 (PSS): floor 274, boot 487, `apk add` 843, peak b.py L2 892, 12 WASM programs 984 (Chromium 165/314/550/583/621); `?mem` barely weighs (192 vs 384 = ~10-16 MB); largest = web content + `apk add` step (+356) + ~36 MB per WASM Worker. Proposed ceilings (sum 700) and auto-protection in ROADMAP M10; nothing decided, waiting for owner/manager.
- **M9 done (#155, 29/11)**: empty python on unkernel = ~73 of ~110 ms is python itself running in WASM (no .pyc in stdlib, hypothesis; Liftoff to prove), not Worker/Module/bridge (~20 ms). Next cheap cut: precompiled .pyc in the catalog.
- **M3 done (#149, 29/11)**: WASM catalog runs on unkernel (Node) through its own bridge (`inkwasi.js` + guest `inkwasi`); python3 -c pass 85 ms; still need to wire it on the page (M2 already landed: `unkernel.js` calls `serveInkWasi(vm.vsock, {sid})`, mounts the overlay and runs `inksoc-uk-setup`).
- **M7 done (#150, 29/11)**: Hub commands run on unkernel (`inkdos-setup` on demand); still need to check in the browser/iPad.
- **M4 done (#146, 29/11)**: `mnt-fs.js` ready (filesFs/handleFs/hostMount), tested on Node with unkernel; still need to wire it on the page when M2 lands.
- **M14b done (#165, 29/11)**: read-only `/mnt` plus Export/Import on WebKit; resolved the write side of M14 for the common path.
- **M5 done (29/11, minimal)**: RAM/CPU counter in the unkernel ☰ (`monitor.js`); full Overview panel only if credit remains.
- **unkernel migration (M0–M6)**: M2 (#147), M3 (#149), M4 (#146), M7 (#150) and M6 (#153, wiring only) done. Everything runs on unkernel (WASM catalog, Store, Files, /mnt, inkvideo), but **the default stays InkSoC**: the owner's gates (29/11) failed on time (b.py +28% Chromium) and memory (RSS > 700 MB; InkSoC does too). unkernel = `?engine=unkernel`; becoming the default = `UK_DEFAULT = true` in app.js after passing `tests/m6-gates.mjs`. Left: M5 monitor, real iPad.
- **Queue by use (owner, 26/11: "siga essa ordem"; most-used Linux terminal apps still incomplete here)**:
  1. ~~74 vim (2)~~ done (#113)
  2. ~~80 GNU grep in WASM~~ done (#116)
  3. ~~81 nano in WASM~~ done (#117)
  4. ~~82 curl in WASM through the network bridge~~ done (#118)
  5. ~~75 official git in WASM~~ done (#119; clone/fetch/push: `apk add --x86 git` + `/usr/bin/git`)
- **From 88 (est. gain / pts)**: ~~89~~ done (clear error; no automatic fallback) (bug that breaks use on Chromium < 137; awk runs again / 1); ~~90~~ done (#133); 91 measure and cut WASM spawn cost (coreutils 12 ms vs busybox 2 ms; est. gain 2–4x on scripts with WASM per line / 1 measure + 2 cut); 92 ls/du in WASM (3x on 50 ms; low priority / 1).
- **From 92 (est. gain / pts)**: 93 `run` op (spawn+wait+output in one round-trip) on the bridge + pool of pre-warmed Workers with cached Module (continues 91; WASM spawn 55 → ~12 ms, x86 through the bridge 20 → ≤ 5 ms; 3); measure pure X and wasi.js fd_write cost per echo (1, before 94); 94 dash opt-in (`apk add dash`, subshell/`$( )`/pipe in process; only if 93 delivers S ≤ 12 and X ≤ 5; 20–100x on pure shell script, 0 on glue script; 3.5). Study: `docs/wasm-shell-study.md`.
- **91 done (#136): proposals (91 numbering; the manager renumbers: 92 is already the shell study) (est. gain / pts)**: real-page WASM spawn = 42–75 ms against busybox 1.3–2 ms. **92 measure/guarantee Module and cwd-slot cache with an `apk add` program** (49/49 spawns compiled the Module and setup cost 19 ms on 9 MB; if the cache only holds outside `put`, the bench must install like apk; if the key comes 0, fix: −13 to −15 ms Module and −12 ms setup per coreutils spawn, −25 ms of ~61, 1–2 pts, best ratio); **93 pool of pre-warmed Workers** (birth 9 ms + load; reuse the Worker; −9 to −10 ms per spawn, ~15%, 2 pts); **94 fewer trips to the service worker**: 10–11 WASI calls ~1.6 ms each = 16–18 ms on `cut`/grep (group getcwd+opendir of setup into one call or use SharedArrayBuffer/Atomics; −8 to −12 ms, 2–3 pts); **95 output -> wasi-end 7.6 ms (9 MB) / 1.9 ms (0.7 MB)** and byte copy 4.6 ms: do not copy the bytes when the page has the Module (−4.6 ms on coreutils; 1 pt). Suggested order: 92, 94, 93, 95.
- **Out**: ruby test (owner: do not do).
- **Next week**: continue the queue above from where it stops.
- **PRs left open on purpose**: #80 (do not merge), #38 (iPad test).
- **User workaround**: WASM command missing a function → call the x86 version by full path (`busybox find ...`, `/usr/bin/python3` after `apk add --x86 python3`).

## 10. Log (1 line per merge, newest on top)
Format: `YYYY-MM-DD | #PR | item | short result | next step`
- 2026-11-29 | #173 | DOC2 ph.2 | GERENTE.md + CLAUDE.md translated to English; README M-table updated (M14b done, M11c/M15 blocked, M16 running); xterm-addon-web-links in third-party | next: manager
- 2026-11-29 | #162 (draft) | M15 WASM text tools | blocked at 4/4 rounds, 2 pts burned: gzip+grep+sort in WASM cut b.py L1+L2 64.2→48.6 s vs busybox but still above InkSoC 39.1 s [CI-Chromium]; WebKit hang when two WASM gzip run in a pipe (900 s); WASM start +30–60 ms | root cause in bridge (M16)
- 2026-11-29 | #171 | DOC2 ph.1 | docs translated to English (TESTE-IPAD, wasm-shell-study, LOG-ARQUIVO; PROTOCOL/ROOTFS-PLAN already EN) | phase 2
- 2026-11-29 | #169 (draft) | M11c apk from a same-origin Pages mirror (unkernel) | blocked: 1 CI round, green, no gain: PSS after `apk add python3` 874 with the mirror vs 794 without [CI-WebKit] (+80; target -150), 2x faster (2,3 vs 4,7 s); 9p reads leave garbage like Wisp; 2,5 pts burned | other subsystem next; resume only with modules kept out of the guest (inkwasi.js compiles from the page) + manager OK
- 2026-11-29 | UI1 (draft) | clickable links in the terminal | xterm-addon-web-links 0.9.0 vendored (MIT, for xterm 5.3.0), app.js?v=105; tap opens new tab | next: queue
- 2026-11-29 | #165 | M14b Export/Import + read-only /mnt | done, squash merge (2 of 2 CI rounds; WebKit 7/7 [CI-WebKit], Chromium 7/7 [CI-Chromium]) | next: M14 unlocked for UI only; follow the queue
- 2026-11-29 | DOC1 | README + docs/ABOUT.md | README rewritten in English (what it is, usage, "Our path" with [CI-*] tags, inspirations, third-party code, layout, tests); proposed GitHub About text in docs/ABOUT.md (owner pastes it in Settings); parallel-work rule and English-docs rule in CLAUDE.md (1 pt, 1 CI round) | next: manager hands About text to the owner; DOC2 = translate ROADMAP/GERENTE/docs

Older records: `docs/LOG-ARQUIVO.md`.
