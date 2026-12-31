Do not merge without the owner's explicit approval for this PR.

**X86-WINE-PAGE step 4: Wine memory mode on the page path (opt-in `X86_MEM=wine`)**

Contains #1049 (docs), #1052 (Wine step 1, `mem2.mjs`) and #1059 (X86-BRIDGE-UNIX, AF_UNIX + SCM_RIGHTS), merged; origin/main (8db10682) merged.

## What it does
- `X86_MEM=wine x86run PROG` (off by default; any other `X86_MEM` value is an error) builds the x86jit machine in `x86-worker.js` on the two-area Wine layout (KUSER at 0x7ffe0000, low reserve in area L; program/mmap/stack in area H). `X86_WINE_H=MB` sizes area H (memory = 2 GB + H).
- fork in Wine mode copies only the accessible ranges of both areas (`os/fork.mjs`).
- In Wine mode, execve / posix_spawn / vfork+execve of an x86-64 ELF stays on x86jit in Wine mode (`remote.mjs` rewrites it to an execve of the stub, as `x86run`). Off: binfmt/qemu as before.
- Wine mode only: `fchdir` (via `/proc/self/fd/N`), `X86_SYSLOG=1`, and one console line per process with the memory it made accessible.

## Results (one run each, shared host; nothing on iPhone/iPad)
- Page rows (CI X86-M3 rows `WINE-PAGE …`; [container-Chromium 159] and [container-WebKit 26.6]): KUSER/reserve/view/commit, fork copies the maps, execve/posix_spawn/vfork of an x86 ELF stay on x86jit, 10 forks + wait: all OK. Off mode: flat layout, Wine maps refused, x86 exec goes to the kernel, as before.
- **Wine** (`wine cmd /c echo hello-page`, trimmed Alpine Wine 11.21, not in the repo): wine and wineserver run on x86jit, wineserver's socket works (BRIDGE-UNIX), wine connects to it and creates the prefix (`system.reg`, `user.reg`), then stops after ~6 s at `virtual_init_user_shared_data failed to remap the process USD`: `mmap(NULL, 0x738, PROT_READ|PROT_WRITE, MAP_SHARED, <fd from wineserver>, 0)` = ENODEV. **Next stop: shared memory between processes** (not built here). qemu-x86_64 on the same page prints hello in 219 s [Chromium] / 202 s [WebKit].
- Memory: Wine processes made 9.6-21.7 MB accessible; at most 3 x86 processes at once (fork cap 8 not raised). Live Wine-sized processes: [container-Chromium] +29-34 MB each (16-24 fit); [container-WebKit] +1.1 GB each in Wine mode (7 fit, the 8th gets `Out of memory`) and **+0.59 GB each in today's flat x86run too**; a bare wasm memory of the same size costs ~20-40 MB there, so the cost comes from the x86jit Worker under JSC, not from the reservation. Details and the memory proposal: `docs/briefs/X86-WINE.md`, "Step 4".

## Off-path identity
Region hashes [Node], same as base f7759e19: sum_mem ba873f4f…48466f34, 7zzs 488ff1d6…5b654ad6, python3.13 acf177d6…a158692e, run-insn 32364 modules 653569de…ddd452c. Node tests OK: remote-node, mem2, mmap 12/12, raise, readlink 13/13, devfiles, region-cap.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
