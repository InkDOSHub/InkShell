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
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -o bin/hello-dyn hello-dyn.c # X86-M4a: dynamic PIE, interpreter /lib/ld-musl-x86_64.so.1 (needs musl-tools)
# X86-M4a: a library loaded by ld-musl through mmap
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -shared -fPIC -o bin/libm4.so m4lib.c &&
  musl-gcc -O2 -s -o bin/hello-lib hello-lib.c -Lbin -lm4
# X86-M4b: system/posix_spawn, execve
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -o bin/spawn-x86 spawn-x86.c &&
  musl-gcc -O2 -s -static -o bin/exec-x86 exec-x86.c
# X86-M5: fork
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -o bin/fork-x86 fork-x86.c
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -o bin/wait-x86 wait-x86.c # X86-SIGCHLD: ash-style wait (SIGCHLD + sigsuspend)
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -Wl,-Ttext-segment=0x10000 -o bin/fork-low fork-x86.c # X86-LOWBASE
gcc -O2 -s -o bin/sys-glibc sys-glibc.c # X86-GLIBC: glibc-built dynamic program (interpreter /lib64/ld-linux-x86-64.so.2), run through gcompat
# X86-THREADS: pthreads (green threads); the same source as musl static and glibc dynamic (glibc tries clone3 first)
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -o bin/threads-x86 threads-x86.c
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -o bin/df-x86 df-x86.c -lpthread # X86-STD-DF: the direction flag (tests/df.mjs)
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -o bin/memhold-x86 memhold-x86.c # X86-WEBKIT-MEM: browser memory per x86 process
gcc -O2 -s -o bin/threads-glibc threads-x86.c -lpthread
# X86-WINE-PAGE: process/IPC features Wine's wineserver model uses (static musl, Alpine x86-64: gcc -static ... -lpthread)
command -v musl-gcc >/dev/null && musl-gcc -O1 -s -static -o bin/procipc-x86 procipc-x86.c -lpthread
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -o bin/winepage-x86 winepage-x86.c # X86-WINE-PAGE step 4 (m3-inkshell.mjs, tests/wine-page.mjs)
# X86-BRIDGE-SHM: shared maps in one process (tests/shm.mjs)
command -v musl-gcc >/dev/null && musl-gcc -O2 -s -static -o bin/shm-x86 shm-x86.c
