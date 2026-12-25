#!/bin/sh
# Build the aarch64 loops (static, non-PIE ELF64, no libc). Needs clang + ld.lld (any host).
set -e
cd "$(dirname "$0")"
mkdir -p bin
for t in sum_reg sum_mem sum_call; do
  for n in 1000000000 10000000 1000; do
    { echo ".set N, $n"; cat $t.s; } | clang --target=aarch64-linux-gnu -c -x assembler -o bin/$t.$n.o -
    ld.lld -static -o bin/$t.$n bin/$t.$n.o
    rm bin/$t.$n.o
  done
done
