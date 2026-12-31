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
