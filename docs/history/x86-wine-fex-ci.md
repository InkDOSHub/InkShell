# X86-WINE-FEX-CI (record of PR #1081, not merged)

> The workflow and scripts are on branch `claude/x86-wine-fex-ci-1798692799` (head 7d829514). Runs: 52904676578, 52905331109, 52944262225.

# X86-WINE-FEX-CI: Wine + FEX on a real arm64 Linux (measurement only)

Workflow `.github/workflows/x86-wine-fex.yml`, scripts `prep.sh` (fetches FEX / Hangover pieces) and `cell.sh` (one cell).
`hello.c` is the study's program: prints `hello-exe bits=N sum=... loop_ms=...` after a 100M-step loop.
Arm cells run on `ubuntu-24.04-arm` (4 cores, native). `xq-*` cells run the same Alpine container on an x86-64 runner
through binfmt qemu-aarch64 (every aarch64 process emulated; `QEMU_CPU` picks the model).

## Result (runs 52904676578, 52905331109, 52944262225)

| cell | Wine | x86 emulator dll | hello32 | hello64 | first error |
|---|---|---|---|---|---|
| alp-apk | Alpine edge 11.21 (musl) | edge fex-emu 2608 `xtajit.dll` | OK 0.6 s | FAIL | `xtajit:ExitToX64 x64 emulation not implemented` (no ARM64EC FEX in Alpine) |
| alp-ppa | Alpine edge 11.21 | PPA 2612 via `Wow64\x86` / `Wow64\amd64` keys | FAIL | OK 0.5 s | i386: `could not load kernel32.dll, status c0000135` |
| **alp-ppaxta** | Alpine edge 11.21 | PPA 2612 `libwow64fex.dll` **named `xtajit.dll`**, `Wow64\amd64`=`libarm64ecfex.dll` | **OK 0.6 s** | **OK 0.6 s** | - |
| alp-ho | Alpine edge 11.21 | Hangover 12.0-rc3 FEX dlls via keys | FAIL | OK 0.6 s | i386: c0000135 |
| alp-box | Alpine edge 11.21 | Hangover wowbox64.dll via key | FAIL | (none) | i386: c0000135 |
| ubu-ho | Hangover 12.0-rc3 (glibc, Ubuntu 24.04) | Hangover FEX dlls via keys | OK 0.6 s | OK 0.5 s | - |
| ubu-hoppa | Hangover 12.0-rc3 (glibc) | PPA 2612 dlls via keys | OK 0.6 s | OK 0.6 s | - |
| ubu-apt | Ubuntu 25.10 wine 10.0 | PPA 2612 via keys | FAIL | FAIL | i386: `syswow64\ntdll.dll` c0000135; amd64: aarch64 ntdll is not ARM64EC (c00000bb) |
| xq-apk-max / n1 / a53 | Alpine edge 11.21 under qemu | edge `xtajit.dll` | OK 3.3 s (loop 1097 / 624 / 628 ms) | FAIL (as alp-apk) | - |
| xq-ppa-max | Alpine edge 11.21 under qemu | PPA via keys | FAIL (c0000135, as alp-ppa) | OK 3.3 s | - |

Native loop: 176 ms in every printing arm cell. Wineboot 11-18 s on the runner, 22-28 s under qemu.
A proot / proot -q qemu-aarch64 attempt on the arm runner hung (tracees left behind after the run) and was dropped.

## Verdict

- The i386 crash seen in the page (`c0000005` in i386 ntdll near EIP 0x7bdff293) does **not** come from Alpine/musl, from
  Wine 11.21 or from FEX 2608/2612: the same Alpine edge packages print on real arm64 and under full qemu-aarch64
  emulation (cortex-a53 to max). What is left is something the page (and the study's qemu + proot run) has and these
  runs do not.
- Wine 11.21 does not take an i386 emulator from `HKLM\Software\Microsoft\Wow64\x86` with a name other than
  `xtajit.dll` (c0000135 for kernel32 with FEX 2612, Hangover FEX and box64). Hangover's Wine 12.0-rc3 does. Naming the
  dll `xtajit.dll` works. The `Wow64\amd64` key works in 11.21.
- hello64 (x86-64) needs an ARM64EC FEX (`libarm64ecfex.dll`); Alpine's fex-emu has none, the PPA one works with
  Alpine's Wine.

## What the page would need (cell alp-ppaxta)

- apk (edge): `wine` 11.21-r0 (309 MB download, 1.36 GB installed) - already used by the study.
- From the FEX PPA `fex-emu-wine` 2612.1 deb (MIT, PE files, distro independent): `libwow64fex.dll` (5.4 MB) copied as
  `/usr/lib/wine/aarch64-windows/xtajit.dll`, and `libarm64ecfex.dll` (6.1 MB) into the same folder.
- Registry: `HKLM\Software\Microsoft\Wow64\amd64` (Default) = `libarm64ecfex.dll`. (Naming it `xtajit64.dll` would
  avoid the key; not measured.)

## In the page (2026-12-31, container WebKit and Chromium, `?data=0&mem=4096`, main at the time)

Layout of cell alp-ppaxta, with Wine trimmed so it fits the 2 GB root (Wine 11.21 + deps = 1646 MB installed; the
prefix made by `wineboot` copies the dlls again, so the untrimmed install fills the disk: `No space left on device`).
Dropped after `apk add` (436 files, about 880 MB): `libLLVM.so.23.1` and `libgallium` (mesa, no display here) and,
in `aarch64-windows` and `i386-windows`, icu, wined3d, d3d*/dxgi/ddraw, opengl32, mshtml, ieframe, jscript, vbscript,
msxml*, quartz, mf*, winegstreamer, dm*/dsound, windowscodecs, winsqlite3, d2d1, dwrite, xaudio/xact/x3daudio, dinput*,
wmp/wmvcore and codec dlls, msvcp*/msvcr1x*, vcomp*, windows.* (WinRT), winedbg, wineps, aero.msstyles, icudtl.dat.
After that: Wine dirs 679 MB, prefix 506 MB, root 64% used. The FEX dlls must be in place before `wineboot` (it copies
them into `C:\windows\system32`; put there after, Wine answers c0000135).

| step | WebKit | Chromium |
|---|---|---|
| `apk add` edge wine (cached mirror) | 48.8 s | 61.7 s |
| wineboot -i + wineserver -w | 23.8 s | 22.6 s |
| hello32 (TSO on, default) | FAIL rc=5, 0.3-0.5 s | FAIL rc=5, 0.3-0.5 s |
| hello64, `Wow64\amd64` key | FAIL rc=5: prints `hello-exe bits=` then `Unhandled page fault ... 21FDBC` | same |
| hello64, dll named `xtajit64.dll`, no key | same crash (the name works: FEX loads) | same |
| hello64 with `FEX_TSOENABLED=0` | **OK** 0.8-0.9 s, loop 475-503 ms | **OK** 0.8-0.9 s, loop 455-485 ms |
| hello32 with `FEX_TSOENABLED=0` | FAIL rc=53 `could not load kernel32.dll` | same |
| browser RSS during the runs | 3.2-3.7 GB | 2.6 GB |
| max maps of one browser process | 6-20k | 3.9k |

Native loop on the runner: 176 ms (lower is better).

**Cause (from `WINEDEBUG=+seh,+loaddll` and `strace` in the page, diffed with run 52944262225 which has zero exceptions):**
the page's CPU raises `SIGBUS BUS_ADRALN` on unaligned acquire/release, exclusive and atomic accesses
(`ldar`, `ldapr`, `stlr`, `ldxr`, `casal`, `ldadd` at offsets 1, 2, 4: probe `ua.c`). Its `/proc/cpuinfo` lists
`atomics` but not `uscat` (FEAT_LSE2) nor `lrcpc`. The runner's CPU lists `uscat lrcpc ilrcpc` and none of them faults
(job `ua`, run 52950519696). FEX's x86 memory-order (TSO) emulation turns x86 loads/stores into `ldapr`/`stlr`; an x86
program's 8-byte access at a 4-aligned stack address (hello64: `0x21fdbc`, hello32 inside i386 ntdll: `0x1602a6`)
then faults, and Wine reports it as an access violation that nothing handles. With `FEX_TSOENABLED=0` FEX uses plain
loads/stores and hello64 prints. The page has one core, so TSO emulation buys nothing there.

hello32 with `FEX_TSOENABLED=0` prints on the runner (cell alp-ppaxta-tso0, run 52950519696) but not in the page: the
i386 ntdll looks for kernel32 with an empty load path (`load_dll looking for L"kernel32.dll" in (null)`), with no
exception and no SIGBUS. That is a second, page-only problem, not found yet.

What the page would need for hello64 today: the alp-ppaxta files (about 11.5 MB of FEX dlls, MIT) placed before
`wineboot`, the trimmed Wine above, and `FEX_TSOENABLED=0` in the environment. Fix candidates for both programs: give
the unkernel's CPU LSE2 behaviour (unaligned `ldar`/`ldapr`/`stlr`/LSE atomics inside 16 bytes do not fault, and
`uscat` in HWCAP), then retest TSO on; then chase the i386 empty load path.
