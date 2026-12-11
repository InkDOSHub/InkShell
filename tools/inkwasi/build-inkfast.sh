#!/bin/sh
# Builds inkfast.c (item FAST-DISPATCH, no libc) for aarch64 Linux: overlay/usr/lib/inksoc/inkfast. Needs clang + lld. Run from anywhere.
set -e
cd "$(dirname "$0")"
OUT=${1:-../../overlay/usr/lib/inksoc/inkfast}
mkdir -p "$(dirname "$OUT")"
clang --target=aarch64-linux-gnu -std=c11 -O2 -Wall -Wextra -ffreestanding -fno-builtin -fno-stack-protector \
  -fno-asynchronous-unwind-tables -fno-pic -nostdlib -static -fuse-ld=lld -Wl,--build-id=none -Wl,-s \
  -o "$OUT" inkfast.c
chmod 755 "$OUT"
