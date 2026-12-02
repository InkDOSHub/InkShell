#!/bin/bash
# Item S2 (owner 1/12: "recompile the kernel with swap"): rebuilds the unkernel guest kernel (GPL-2.0, Linux 7.3.4 + the
# pithings/unkernel series) at the exact upstream commit of the vendored npm version, with config changes only
# (tools/unkernel-config.py): CONFIG_SWAP=y (upstream: "# CONFIG_SWAP is not set"; S2) and zram with LZ4 (S3a). Same toolchain and steps as upstream's release.yml
# (patched wasm-ld 22, kwemu with JIT, UP + SMP kernels, Binaryen lowering). The base initramfs, command line and data disk
# template are taken unchanged from the npm bundle (tools/unkernel-rebundle.mjs); only the kernel and its SMP patch change.
# Runs in GitHub Actions (.github/workflows/uk-kernel.yml); the caller restores the toolchain/tree caches first.
# usage: bash tools/unkernel-kernel.sh <pithings/unkernel checkout at UK_COMMIT> <out dir>
# out: kernel-up.wasm, kernel-smp.wasm (vmlinux32.wasm of each), kernel-config.diff (.config without -> with swap)
set -euo pipefail
UK=$(realpath "$1"); OUT=$(realpath -m "$2"); mkdir -p "$OUT"
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$UK"
P=kernel/patches/linux/wasm-add-kw_defconfig.patch
python3 "$HERE/unkernel-config.py" "$P"   # idempotent; fixes the hunk size
git diff --stat
zig build -Dkwemu-jit=true -Dcpu=baseline
zig build -Dkwemu-jit=true -Dkwemu-atomics=true -Dcpu=baseline --prefix vendor/build/kwemu-smp
export KWEMU="$UK/zig-out/lib/libkwemu.a" KWEMU_SMP="$UK/vendor/build/kwemu-smp/lib/libkwemu.a"
kernel/build.sh kernel   # checks that .config has CONFIG_SWAP=y (check_config), else fails
kernel/build.sh smp
cp vendor/build/kernel/vmlinux32.wasm "$OUT/kernel-up.wasm"
cp vendor/build/kernel-smp/vmlinux32.wasm "$OUT/kernel-smp.wasm"
grep -qx 'CONFIG_SWAP=y' vendor/build/kernel/.config
grep -qx 'CONFIG_SWAP=y' vendor/build/kernel-smp/.config
for o in CONFIG_ZRAM=y CONFIG_ZSMALLOC=y CONFIG_ZRAM_DEF_COMP_LZ4=y; do grep -qx "$o" vendor/build/kernel/.config && grep -qx "$o" vendor/build/kernel-smp/.config; done
# the config diff: the same fragment with swap off, configured in a scratch dir, against the built .config
KS=vendor/src/linux-wasm-kernel C=$KS/arch/wasm/configs
sed -e 's/^CONFIG_SWAP=y$/# CONFIG_SWAP is not set/' -e '/^CONFIG_ZRAM/d' "$C/kw_defconfig" > "$C/kw_noswap_defconfig"
(
  set +u; . kernel/tools/env.sh; use_real_host_tools
  make -s -C "$KS" O="$UK/vendor/build/noswap" ARCH=wasm LLVM="$UK/kernel/tools/fake-llvm/" REAL_LLVM="$UK/vendor/toolchain/bin/" \
    CROSS_COMPILE=wasm64-unknown-unknown- HOSTCC=gcc kw_noswap_defconfig
)
rm -f "$C/kw_noswap_defconfig"
diff -u --label 'kw_defconfig (upstream, CONFIG_SWAP off)' --label 'kw_defconfig + CONFIG_SWAP=y (S2) + zram LZ4 (S3a), InkShell' \
  <(grep -v '^# Automatically generated\|^# Linux/wasm' vendor/build/noswap/.config) \
  <(grep -v '^# Automatically generated\|^# Linux/wasm' vendor/build/kernel/.config) > "$OUT/kernel-config.diff" || true
cat "$OUT/kernel-config.diff"
git diff "$P" > "$OUT/kw_defconfig-swap.patch"
ls -l "$OUT"
