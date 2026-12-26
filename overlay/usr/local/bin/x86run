#!/bin/sh
# x86run PROG [ARGS...]: run a static x86-64 Linux program on x86jit (InkShell's own x86-64 -> WebAssembly JIT, item
# X86-M3) instead of qemu-x86_64, which stays the default for x86 files. Early: static ELFs, no fork/threads/signals.
# How: the bridge's guest stub (/usr/lib/inksoc/inkwasi) sends the file to the page, which sees an ELF and runs it in
# x86-worker.js; the program's file, pipe and terminal calls are made by the stub, so they are this Linux's.
case $1 in
  '') echo "usage: x86run PROG [ARGS...]   (static x86-64 ELF, run on x86jit instead of qemu-x86_64)" >&2; exit 2 ;;
  -h|--help) echo "usage: x86run PROG [ARGS...]   (static x86-64 ELF, run on x86jit instead of qemu-x86_64)"; exit 0 ;;
esac
p=$1
case $p in */*) ;; *) p=$(command -v -- "$p") || { echo "x86run: $1: not found" >&2; exit 127; } ;; esac
[ -f "$p" ] || { echo "x86run: $1: no such file" >&2; exit 127; }
# D547 X86-RELPATH: the program's absolute path, as the kernel gives /proc/self/exe (glibc's $ORIGIN asserts it starts with /);
# argv[0] (and AT_EXECFN) stay as typed
# (the guest's realpath takes no --: a path starting with - gets ./ first)
case $p in -*) p=./$p ;; esac
p=$(realpath "$p") || exit 127
exec /usr/lib/inksoc/inkwasi "$p" "$@"
