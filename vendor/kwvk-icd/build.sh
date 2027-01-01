#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Builds libvulkan_kw.so (the guest's Vulkan ICD, unkernel vk/icd at 8c60aa6 + vk-scan.patch + vk-dedicated.patch + vk-scan2.patch + vk-json.patch + vk-bin.patch + vk-hot.patch + vk-hot2.patch + vk-hot3.patch + vk-submit-stats.patch + vk-win.patch + vk-lost.patch + vk-callcost.patch) for Alpine
# aarch64 musl with clang + lld, into libvulkan_kw.so.gz here. Needs: clang, ld.lld, curl, tar, python3, openssl.
# The sysroot is Alpine v3.24's musl, musl-dev, linux-headers and vulkan-headers packages (sha256 checked).
# VK-FIXES: + vk-nulldesc.patch (VK_EXT_robustness2, nullDescriptor only).
# GL-ZINK-PRESENT: + vk-devtype.patch (KWVK_DEVICE_TYPE=cpu reports a CPU device, opt-in).
# KWVK-D3D9-A: + vk-d3d9a.patch (robustBufferAccess, occlusionQueryPrecise, multiViewport with viewport 0 honoured).
# KWVK-D3D9-B: + vk-d3d9b.patch (fillModeNonSolid, shaderCullDistance, shaderStorageImageWriteWithoutFormat).
set -e
cd "$(dirname "$0")"
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
# Pinned packages; tools/alpine-get.py takes today's one, verified, when Alpine has deleted a pin (404).
get() { python3 "../../tools/alpine-get.py" "$w/$1.apk" "$1" "$2" "$3"; mkdir -p "$w/sr"; tar xzf "$w/$1.apk" -C "$w/sr" 2>/dev/null || :; }
get musl 1.2.6-r5 04912da3d3c9e625407deda74692705f3d714eb9ff9bf0d3a051fe3dede515ac
get musl-dev 1.2.6-r5 f80612338c6661ed2f5fb7c0f15734950c23e50dfd3f3340958bc96c24b59a34
get linux-headers 7.0.0-r1 d61656e81116040ebac0bc8d9046a3ba97f01a00ee085809103576e8a437468f
get vulkan-headers 1.4.347-r0 ef0c91b59fe605fc12e3aa8864e3bef22883f102c3a5bc7f0eae84bf002ef296
rm -f "$w/sr/usr/lib/libc.so" && cp "$w/sr/lib/ld-musl-aarch64.so.1" "$w/sr/usr/lib/libc.so"
clang --target=aarch64-linux-musl --sysroot="$w/sr" -O2 -g0 -Wall -Wextra -Wno-unused-parameter -fPIC -fvisibility=hidden \
  -D_GNU_SOURCE -fuse-ld=lld -nostdlib -shared -Wl,-soname,libvulkan_kw.so -Wl,--build-id=none -s -o "$w/libvulkan_kw.so" \
  src/icd.c src/link.c src/spirv.c src/wsi.c -L"$w/sr/usr/lib" -lc
# ICD-HOT: the same link without -s (the same code addresses), for its code symbols: tests/perf-game.mjs gives the ICD's
# samples by function. Line 1: "delta 0x..." = address minus file offset of the code; then "address name", sorted
clang --target=aarch64-linux-musl --sysroot="$w/sr" -O2 -g0 -Wall -Wextra -Wno-unused-parameter -fPIC -fvisibility=hidden \
  -D_GNU_SOURCE -fuse-ld=lld -nostdlib -shared -Wl,-soname,libvulkan_kw.so -Wl,--build-id=none -o "$w/full.so" \
  src/icd.c src/link.c src/spirv.c src/wsi.c -L"$w/sr/usr/lib" -lc
set -- $(llvm-readelf -lW "$w/full.so" | awk '$1=="LOAD" && / E / {print $2, $3; exit}')
{ printf 'delta 0x%x\n' $(($2 - $1))
  llvm-nm -n "$w/full.so" | awk '$2 ~ /^[tTwW]$/ {print $1, $3}'; } > libvulkan_kw.syms
gzip -9n < "$w/libvulkan_kw.so" > libvulkan_kw.so.gz
sha256sum "$w/libvulkan_kw.so" | cut -d' ' -f1
