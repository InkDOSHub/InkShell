// X86-GLIBC: glibc functions that gcompat (libgcompat.so.0) lacks, for glibc-built x86-64 programs under x86run. Preloaded with
// libgcompat by x86-worker.js. No libc: it loads under any loader. MIT, InkShell's own.
// Build (any x86-64 Linux with gcc): gcc -O2 -s -shared -fPIC -nostdlib -fno-stack-protector -Wl,--hash-style=both,-z,noseparate-code,--build-id=none \
//   -o overlay/usr/lib/inksoc/x86/libinkglibc.so x86jit/shim/inkglibc.c
#include <stddef.h>

// 7-Zip (7zz) asks for the threads' CPU set before it starts them. There is one CPU set here (no threads yet, and the browser
// picks the cores): the hint is kept nowhere and the call succeeds, as glibc's does for any valid set.
int pthread_attr_setaffinity_np(void *attr, size_t size, const void *set)
{
  (void)attr;
  (void)size;
  (void)set;
  return 0;
}
