#!/bin/sh
# ICD-CALLCOST: builds tests/vk-callcost/cc.c for Alpine aarch64 (dynamic, musl), the same sysroot as vendor/kwvk-icd/build.sh.
# Usage: sh tests/vk-callcost/build.sh OUT [SOURCE.c] (default cc.c; tests/vk-lost.mjs gives its own). Needs clang, ld.lld, curl, tar, sha256sum.
set -e
out="$1"; here="$(cd "$(dirname "$0")" && pwd)"
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
A=https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64
get() { curl -fsSL -o "$w/$1.apk" "$A/$1-$2.apk"; echo "$3  $w/$1.apk" | sha256sum -c - >/dev/null; mkdir -p "$w/sr"; tar xzf "$w/$1.apk" -C "$w/sr" 2>/dev/null || :; }
get musl 1.2.6-r3 2e17864102278d9049c3a56f1bceed9e8cf287065617e579325123443daed8a5
get musl-dev 1.2.6-r3 45afe0a9f78de3402b6b5d11f5153ed955bf59d59b45344d9c3fed9f4bbf2f66
get linux-headers 7.0.0-r1 d61656e81116040ebac0bc8d9046a3ba97f01a00ee085809103576e8a437468f
get vulkan-headers 1.4.347-r0 ef0c91b59fe605fc12e3aa8864e3bef22883f102c3a5bc7f0eae84bf002ef296
s="$w/sr"; rm -f "$s/usr/lib/libc.so" && cp "$s/lib/ld-musl-aarch64.so.1" "$s/usr/lib/libc.so"
clang --target=aarch64-linux-musl --sysroot="$s" -O2 -Wall -fuse-ld=lld -nostdlib -s -L"$s/usr/lib" "$s/usr/lib/crt1.o" "$s/usr/lib/crti.o" \
  "${2:-$here/cc.c}" -lc "$s/usr/lib/crtn.o" -Wl,-dynamic-linker,/lib/ld-musl-aarch64.so.1 -o "$out"
