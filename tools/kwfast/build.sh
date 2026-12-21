#!/bin/sh
# Builds overlay/usr/lib/inksoc/libkwfast.so (aarch64 musl, no libc needed) from kwfast.c with clang + lld.
# usage: sh tools/kwfast/build.sh   (then rebuild overlay.tar keeping its file order, and bump overlay.tar?v=)
set -e
cd "$(dirname "$0")"
clang --target=aarch64-linux-musl -O2 -fPIC -shared -nostdlib -ffreestanding -fno-builtin -fuse-ld=lld \
  -Wl,-soname,libkwfast.so -Wl,--build-id=none -s -o ../../overlay/usr/lib/inksoc/libkwfast.so kwfast.c
