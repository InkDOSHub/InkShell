#!/bin/sh
# Build the M1 test programs (static, non-PIE ELF64). Needs binutils on x86-64.
set -e
cd "$(dirname "$0")"
mkdir -p bin
for t in sum_reg sum_mem sum_call; do
  for n in 1000000000 10000000 1000; do
    as --defsym N=$n -o bin/$t.$n.o $t.s
    ld -static -o bin/$t.$n bin/$t.$n.o
    rm bin/$t.$n.o
  done
done
as -o bin/hello.o hello.s && ld -static -o bin/hello bin/hello.o && rm bin/hello.o
gcc -O2 -o bin/nativeregs nativeregs.c
