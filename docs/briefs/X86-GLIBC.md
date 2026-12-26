# X86-GLIBC: glibc-built x86-64 programs run through gcompat

## Goal
`x86run 7zz` (the official glibc-built 7-Zip, dynamic) runs from the default sysroot that `x86setup` makes, like
`hello-dyn` (musl) already does. Most x86-64 Linux binaries people download are glibc-built.

## Measure today (X86-ROOT-SETUP, #938, main 6299a22)
- `hello-dyn` (musl PIE): runs.
- `7zz` (glibc): `execve: No such file or directory` (the "extra, not a gate" line in `x86jit/x86-setup.mjs`).

## Find the cause first (no fix before this)
Print, in the CI test:
1. `7zz`'s PT_INTERP (`readelf -l` on the host, or x86run's own `elfInterp`).
2. Inside the sysroot: `ls -l` of that path, with `/lib` and `/lib64`, and `readlink` of each hop.
3. Where x86run (M4a) looks: does it resolve the interpreter path and its symlinks inside `$X86_ROOT`, including
   absolute symlink targets (`/lib/...` must mean `$X86_ROOT/lib/...`, not the guest's aarch64 `/lib`)?
Likely causes, in order: the `/lib64/ld-linux-x86-64.so.2` path is missing; an absolute symlink is resolved outside
the sysroot; or gcompat's loader needs a library x86run doesn't map.

## Fix (the smallest one that matches the cause)
- Path missing: `x86setup` adds the `lib64` link inside the sysroot (idempotent; the second run is still a no-op).
- Symlinks resolved outside: x86run resolves every hop inside `$X86_ROOT` (and can't escape it with `..`).
- Next blocker (a missing syscall or symbol): stop and report it as its own item, with the first missing call.

## Test
In `x86jit/x86-setup.mjs` (CI x86-m3), move `7zz` from "extra" to a gate: `7zz i` and an `a`/`x` round trip
byte-equal to native, from the default sysroot. 7zz is fetched by pinned URL + sha256, never committed. Ends with
`=== SUMMARY ===`.

## Gate
Served files change (x86run, overlay, x86-worker), so the full 8 at the exact final head. Bump `?v=`.

## Done when
`x86setup` then `x86run 7zz i` works with no extra step, in chromium and webkit CI.
