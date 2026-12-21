# tools/jit2: the engine's bundle built from source (items JIT-BUILD, JIT2)

`build.sh base` builds unkernel's `unkernel.wasm` (Linux kernel + kwemu, the aarch64 CPU with its JIT, + base initramfs)
from upstream [pithings/unkernel](https://github.com/pithings/unkernel) at the vendored commit `8c60aa6`, with the steps
of upstream's `release.yml`. Upstream builds are reproducible, so the result must equal `vendor/unkernel/unkernel.wasm`.

`build.sh jit2` builds the same commit plus `patches/*.patch` into `vendor/unkernel-jit2/unkernel.wasm`, the bundle the
page loads only with `?jit2=1` (the default stays `vendor/unkernel/`). The patches touch kwemu's sources (`src/`) only:
`include/kw_emu.h` (ABI 6) is unchanged, so the bundle pairs with the vendored `web.mjs`.

| Patch | What | Upstream's own number |
| --- | --- | --- |
| 0001 | upstream b6e533c (#323, 14/12): SoftTLB check coalescing, structured regions, 4-way block table, transfer cache | work-bench -17.8% main-thread cycles (x64, Node) |
| 0002 | upstream 580e63d (#371, 17/12): scalar FP kept in v128, FMULX/FRECPS/FRSQRTS compiled | - |

InkShell's own JIT changes (item JIT2) go here as later patches, measured with `tests/jit-cost.mjs` (JIT-BRIEF), and are
offered upstream. License: GPL-2.0-or-later (upstream's LICENSE), like the engine; THIRD_PARTY_LICENSES.md has the row.

## First build (JIT-BUILD run 50792045142)

| | bytes | sha256 |
|---|---|---|
| base (upstream 8c60aa6, rebuilt here) | 13346400 | 82173a3e… |
| vendor/unkernel/unkernel.wasm (upstream release) | 13346400 | 462be42a… |
| jit2 (+ 2 patches) → vendor/unkernel-jit2/unkernel.wasm | 13403738 | 53171530… |

- base and vendor differ in 172 bytes, all from the compiler's version string. The kernel's banner embeds clang's git commit 3 times, 40 bytes each. That commit is e4d41d6 from apt.llvm.org here, and 7e959b5 upstream. The other 52 bytes are in a 64-byte compressed block, most likely the gzipped kernel config, which holds the same string. No code differs, so the build reproduces upstream.
- A build takes about 40 min (the patched lld is built from source).
