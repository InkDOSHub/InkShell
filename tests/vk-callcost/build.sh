#!/bin/sh
# ICD-CALLCOST: builds tests/vk-callcost/cc.c for Alpine aarch64 (dynamic, musl), the same sysroot as vendor/kwvk-icd/build.sh.
# Usage: sh tests/vk-callcost/build.sh OUT [SOURCE.c] (default cc.c; tests/vk-lost.mjs gives its own). Needs clang, ld.lld, curl, tar, python3, openssl.
set -e
out="$1"; here="$(cd "$(dirname "$0")" && pwd)"
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
# Pinned packages; tools/alpine-get.py takes today's one, verified, when Alpine has deleted a pin (404).
get() { python3 "$here/../../tools/alpine-get.py" "$w/$1.apk" "$1" "$2" "$3"; mkdir -p "$w/sr"; tar xzf "$w/$1.apk" -C "$w/sr" 2>/dev/null || :; }
get musl 1.2.6-r5 04912da3d3c9e625407deda74692705f3d714eb9ff9bf0d3a051fe3dede515ac
get musl-dev 1.2.6-r5 f80612338c6661ed2f5fb7c0f15734950c23e50dfd3f3340958bc96c24b59a34
get linux-headers 7.0.0-r1 d61656e81116040ebac0bc8d9046a3ba97f01a00ee085809103576e8a437468f
get vulkan-headers 1.4.347-r0 ef0c91b59fe605fc12e3aa8864e3bef22883f102c3a5bc7f0eae84bf002ef296
s="$w/sr"; rm -f "$s/usr/lib/libc.so" && cp "$s/lib/ld-musl-aarch64.so.1" "$s/usr/lib/libc.so"
clang --target=aarch64-linux-musl --sysroot="$s" -O2 -Wall -fuse-ld=lld -nostdlib -s -L"$s/usr/lib" "$s/usr/lib/crt1.o" "$s/usr/lib/crti.o" \
  "${2:-$here/cc.c}" -lc "$s/usr/lib/crtn.o" -Wl,-dynamic-linker,/lib/ld-musl-aarch64.so.1 -o "$out"
