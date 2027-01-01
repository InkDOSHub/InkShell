# InkShell roadmap

CONTROLE: seguir (gerente: sessão Claude 01Sq8Xj1, 2026-12-16)
BETA: 1.0 beta 1 is out. Open items: `docs/STATE.md`. Full text up to 31/12: `docs/history/ROADMAP-until-2026-12-31.md`.

## Direction
- **WebKit first (owner 29/12):** when WebKit (Safari, every iOS browser) and Chrome conflict, WebKit wins, in performance
  and in the order of work. No Chrome function may break.
- **"Esquece a 1.0" (owner 29/12):** x86 and Wine resume; the 28/12 audit-then-fixes order is set aside.
- **Order (owner 31/12):** multi-core (default since #1083) > hello64 and hello32 in Wine > DX9 > DX11 > DX12.
- **Where we are (01/01):** multi-core and hello64/hello32 done on the owner's iPhone. DX9 on path D (owner 01/01:
  kwvk gets the features DXVK needs; WineD3D-on-Zink shortcut not chosen): D3D9 sample OK on the iPhone through WineD3D
  on the CPU (23-26 ms/frame); DXVK 1.10.3 runs on kwvk in Safari (clear at 2.38 ms/frame), triangle next (KWVK-7C).
  Plan: `docs/briefs/DX9.md` section 5 (rows 1-6 and 7a done). Stage 5 goes up to DX11; DX12 waits for WebGPU bindless.
- **Memory with 4 cores (owner 01/01, deferred):** WebKit garbage grows with 4 cores, so a 1 GB guest peaks near 1.4 GB
  in the tab; the owner runs 700-768 MB. Not investigated now.
- **Main goal (owner 24/12):** the system lives around the Linux terminal, with WebKit features as its hardware.
- **Goal (owner 19/12):** close to 1:1 with the Linux and macOS terminals, near native speed. Measured by COMPAT-SCORE
  (`tests/compat/compat.sh`, bigger is better) and realbench vs native (smaller is better); gaps go in `docs/LIMITS.md`.
- x86 programs and games: 64-bit only for now (owner 26/12); the Wine stage also runs `hello32.exe`.

## Launch principles (owner 18/12), in this order
1. Same behaviour in every browser; a difference only where the browser forces it, and the terminal says so.
2. Short learning curve: commands, options and output as on Linux (Alpine, GNU) and the macOS Terminal.
3. Function gain: tools iOS has no app for, or only paid ones.
4. Close to macOS (XeOS also in look and desktop habits).

Every hypothesis is checked against the records and a real number; an owner decision changes only with new data.

## Public claims
State facts anyone can repeat (the command, the number), never comparisons that age. EXE-WEB proof ladder (owner 20/12):
each post claims only the step reached, says what does not work, gives link + command.

## Watching and later (not in STATE until picked)
| Item | What |
|---|---|
| DASH-SUBST, IPAD-BIGFILE | some large pipes and file steps 2-4x slower on iPad Safari; not reproduced in CI |
| ALTGR | AltGr on a German iPad keyboard: fine when simulated, real device unconfirmed |
| XEOS-SW | XeOS gives no service worker (worked around with a disk mirror); owner checks on the iPad |
| PY-WASI | threads / AF_UNIX for the WebAssembly python3 (PY-AUTO done; deeper options open) |
| JIT2 | done (#896); open, not blocking: spawn after a long loop 0-11% slower [CI-WebKit], 8-11% [container-WebKit] |
| SPEED | busybox hot commands as WebAssembly, sha256 via WebCrypto, bigger disk write chunks (not started) |
| WEBCODECS-VIDEO | hardware routing on main (#980); quality and bitrate steps in #1039, #1043 |
| EXE-WEB | next proofs: Khronos Vulkan CTS pass rate, a public D3D11 sample |
| SOAK-SAFARI-MEM | parked: revisit only if tabs close in real use |
| SHORT-PROGS, BOOT-CACHE, SEC6, AS3b / AS5 / AS6a, multi-line paste | later; measure first |
| DATA-ROOM2 | owner check of /data room on XeOS pending |

## Parked by the owner (29/12): do not resume, merge or extend
#859 (DISK-CHROME), NIGHTLY-7Z-JIT2, #1056 (kept as a research reference for Wine).

## Closed and not doing
See `docs/DEAD-ENDS.md`. Video card 3D front closed 26/12 (Zink on Vulkan, #986, #997); network front closed (#977).
