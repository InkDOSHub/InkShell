#!/usr/bin/env bash
# JIT-BUILD (manager 21/12): build unkernel's bundle (unkernel.wasm: the kernel with kwemu, the aarch64 CPU and its JIT)
# from upstream source, the way upstream's release.yml does, to vendor/unkernel-jit2/.
#   tools/jit2/build.sh base   upstream at the vendored commit, no patches: must match the npm package's unkernel.wasm (NPM_SHA below)
#   tools/jit2/build.sh jit2   the same commit plus tools/jit2/patches/*.patch (kwemu sources only, include/kw_emu.h
#                              untouched, so the bundle pairs with the vendored web.mjs)
#   tools/jit2/build.sh stats  jit2 plus tools/jit2/stats/ with kwemu's counters (-Dkwemu-stats), 1 CPU, for measuring only (JIT-HOPS): the bundle stays
#                              in the work tree ($JIT2_WORK/unkernel-stats.wasm), never in vendor/
#   tools/jit2/build.sh trial | trialstats   jit2 | stats plus tools/jit2/trial/*.patch, for measuring only: both stay in the work
#                              tree ($JIT2_WORK/unkernel-trial.wasm, unkernel-stats.wasm), never in vendor/
# Needs (as in upstream's release.yml): clang/lld/llvm 22, cmake, ninja, flex, bison, bc, m4, e2fsprogs, patch, meson,
# pkg-config, zig 0.16.0, node, pnpm. Work tree: $JIT2_WORK (default ./.jit2-work, gitignored by the workflow's runner).
# The source is GPL-2.0-or-later (upstream LICENSE); our patches are under the same license. THIRD_PARTY_LICENSES has the row.
set -euo pipefail
MODE="${1:-jit2}"
TRIAL=; case "$MODE" in trial) TRIAL=1; MODE=jit2;; trialstats) TRIAL=1; MODE=stats;; esac
UK_REPO=https://github.com/pithings/unkernel
UK_COMMIT=8c60aa603a3e57e385b2abc7217702faf9a6cf81   # = vendor/unkernel/VERSION 0.3.0-261211-8c60aa6
NPM_SHA=462be42ae29e3b0797dbb49fd55bf1a092d8b7f31c4dcd781c42038edd52d61b # npm unkernel@0.3.0-261211-8c60aa6, 13346400 bytes; the default engine until app 528
here="$(cd "$(dirname "$0")" && pwd)"; top="$(cd "$here/../.." && pwd)"
W="${JIT2_WORK:-$top/.jit2-work}"; mkdir -p "$W"
if [ ! -d "$W/uk/.git" ]; then git init -q "$W/uk"; git -C "$W/uk" remote add origin "$UK_REPO"; fi
git -C "$W/uk" fetch -q --depth=1 origin "$UK_COMMIT"
git -C "$W/uk" checkout -q -f --detach FETCH_HEAD
[ "$(git -C "$W/uk" rev-parse HEAD)" = "$UK_COMMIT" ] || { echo "wrong upstream commit"; exit 1; }
git -C "$W/uk" clean -qfdx -e vendor -e zig-out -e .zig-cache -e node_modules
# upstream pins busybox-static-1.37.0-r32 (guest/base/pins.sh), which Alpine's CDN no longer serves (404 since 25/12):
# every mode takes the current r35, sha256 checked by upstream's fetch_verified as before. base no longer matches NPM_SHA
BB_OLD=1.37.0-r32 BB_NEW=1.37.0-r35
BB_SHA_OLD=677be92640c267bb276d96701dbda9c771fcfea7a08a8b7b43d3b2c67e520834
BB_SHA_NEW=dccb891593802ade9f50584c5f88f1e7f3899e34bb13b4c5d9c56ee37441b0f8
sed -i -e "s/$BB_OLD/$BB_NEW/" -e "s/$BB_SHA_OLD/$BB_SHA_NEW/" "$W/uk/guest/base/pins.sh"
grep -q "$BB_SHA_NEW" "$W/uk/guest/base/pins.sh" || { echo "busybox repin failed"; exit 1; }
if [ "$MODE" != base ]; then
  for p in "$here"/patches/*.patch; do git -C "$W/uk" apply --whitespace=nowarn "$p"; echo "applied $(basename "$p")"; done
fi
if [ -n "$TRIAL" ]; then
  ls "$here"/trial/*.patch >/dev/null || { echo "no patches in tools/jit2/trial/"; exit 1; }
  for p in "$here"/trial/*.patch; do git -C "$W/uk" apply --whitespace=nowarn "$p"; echo "applied trial/$(basename "$p")"; done
fi
if [ "$MODE" = stats ]; then git -C "$W/uk" apply --whitespace=nowarn "$here"/stats/*.patch; echo "applied stats/"; fi
cd "$W/uk"
export KW_RELEASE=1 KW_SMP=1
zig build -Dkwemu-jit=true -Dcpu=baseline
zig build -Dkwemu-jit=true -Dkwemu-atomics=true -Dcpu=baseline --prefix vendor/build/kwemu-smp
export KWEMU="$PWD/zig-out/lib/libkwemu.a" KWEMU_SMP="$PWD/vendor/build/kwemu-smp/lib/libkwemu.a"
# JIT-BUILD-REPRO: upstream applies its llvm and kernel patches with `git am`, which stamps each commit with the time of the
# build. LLD writes its git commit into every wasm it links ("LLD 22.1.8 (... llvm-project.git <commit>)"), so two builds that
# missed the cache differed in 175 bytes (that string 3x and the kwpatch header's two image hashes). A fixed committer time
# makes the commit, and so the bundle, the same in every build.
export GIT_COMMITTER_DATE='2026-01-01T00:00:00Z' GIT_AUTHOR_DATE='2026-01-01T00:00:00Z'
[ -x vendor/toolchain/bin/wasm-ld ] || kernel/build.sh toolchain
# patch 0005 adds a kernel patch: a cached kernel tree (actions/cache) has the old series applied, and upstream's
# build never re-applies an existing branch, so drop it to get the series applied again
k=vendor/src/linux-wasm-kernel
if [ "$MODE" != base ] && git -C "$k" rev-parse -q --verify kw-arm64-user >/dev/null 2>&1; then
  git -C "$k" checkout -q --detach && git -C "$k" branch -q -D kw-arm64-user
fi
if [ "$MODE" = stats ]; then
  [ -d node_modules ] || pnpm install --frozen-lockfile
  unset KWEMU KWEMU_SMP; export KW_SMP=0 KWEMU_JIT=1
  "$PWD/guest/build.sh" base; kernel/build.sh stats
  find vendor/build -name 'unkernel-stats.wasm' -exec cp {} "$W/unkernel-stats.wasm" \;
  ls -l "$W/unkernel-stats.wasm"; exit 0
fi
kernel/build.sh kernel
kernel/build.sh smp
[ -d node_modules ] || pnpm install --frozen-lockfile
kernel/build.sh datadisk
kernel/build.sh base
out="$top/vendor/unkernel-jit2"; mkdir -p "$out"
dst="$out/unkernel.wasm"; [ "$MODE" = base ] && dst="$W/unkernel-base.wasm"
[ -n "$TRIAL" ] && dst="$W/unkernel-trial.wasm"
cp vendor/build/bundle/unkernel.wasm "$dst"
# kwemu must not call compiler-rt's 128-bit helpers (src/a64/common.zig): the kernel's wasm module does not link them, so
# such a call is an unresolved import that stops the page when it runs (X86-LSE2: __lshrti3, only with 2+ CPUs).
# Match only an import entry ("env" + name), in the main module or the SMP kwpatch: the main module's name section
# also lists __multi3, a function the kernel defines itself (in every bundle, upstream's too), which is not an import
ti3pat='\x03env[\x07-\x09]__(lshr|ashl|ashr|mul|udiv|div|umod|mod)ti3'
ti3=$( { LC_ALL=C grep -aoP "$ti3pat" "$dst" || true; } | LC_ALL=C tr -d '\000-\011' | sort -u | tr '\n' ' ')
if [ -n "$ti3" ]; then echo "the bundle imports a compiler-rt 128-bit helper: $ti3"; exit 1; fi
[ "$MODE" = jit2 ] && [ -z "$TRIAL" ] && echo "8c60aa6+$(ls "$here"/patches/*.patch | wc -l)p $(sha256sum "$dst" | cut -c1-12)" > "$out/VERSION"
echo "built $MODE: $(stat -c %s "$dst") bytes, sha256 $(sha256sum "$dst" | cut -d' ' -f1)"
echo "npm:         sha256 $NPM_SHA"
