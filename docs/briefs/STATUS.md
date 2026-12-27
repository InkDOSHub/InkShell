# Status of the briefs

One row per brief, with the evidence that sets its status (27/12: squash titles in `git log` of main, open PRs by
`gh api` search, ROADMAP rows). The briefs themselves are not rewritten: only those still useful get updated, when work
on them starts again. "to confirm" means the evidence does not settle it; the owner (or the next agent who works on it)
decides. New briefs carry their own `Status:` line (`docs/briefs/TEMPLATE.md`) and need no row here.

States: active · done · blocked · cancelled · history · to confirm

| Brief | Status | Evidence |
|---|---|---|
| APK-AFTER14 | done | merged #707 (compat second pass) |
| D547-FIXES | done | merged #953 |
| FUZZ-M8 | done | merged #919 |
| GAME-PICK | to confirm | no merge or open PR with this name since 20/12 |
| GL-ZINK | to confirm | GL-ZINK-WEBKIT merged #997; the video/3D front is not taken as closed by inference (owner 27/12) |
| GL-ZINK-PRESENT | done | merged #986 |
| INK-UPDATE-OSC | done | merged #943 |
| JIT2-CHAIN-LOOP | done | merged #948 (off by default) |
| JIT2-REGIONS | done | merged #937 (measured no-go) |
| JIT2-RET | to confirm | step 1 merged #960 (no-go); whether later steps remain is not written |
| JIT2-UPSTREAM | done | merged #921 (report) |
| JIT2-WHERE | done | merged #934 (report) |
| MAC-CMDS2 | done | merged #708 |
| MESA-KOPPER | done | merged #968 (no-go note) |
| NODE-WEBKIT | to confirm | no merge or open PR with this name since 19/12 |
| POST-KIT | to confirm | no merge or open PR with this name since 20/12 |
| UPTIME-LOGS | blocked | step 1 not reproduced in CI (#1038, run 52144336133); next is an aged iPad run, owner's go |
| VK-CTS | to confirm | only the brief commit (20/12); no later merge with this name |
| X86-GLIBC | to confirm | X86-GLIBC-EXE merged #964; rest of the brief not traced |
| X86-M3 | done | merged #925 |
| X86-M5 | done | merged #931 (M5a) and #932 (M5b) |
| X86-MEASURE | to confirm | no merge or open PR with this name since 20/12 |
| X86-NEXT | to confirm | brief merged #923; its levers not traced to a merge |
| X86-POC | to confirm | part (a) merged #974; other parts not traced |
