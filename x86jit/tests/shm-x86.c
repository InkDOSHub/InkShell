// X86-BRIDGE-SHM: x86jit's shared maps in one process (x86jit/os/shm.mjs, X86_MEM=wine): a MAP_SHARED|MAP_ANONYMOUS map
// moves the JIT's fast windows, so the program's own memory below it in area H takes the slow path; both must give
// the same answers as without it. `cost N` (`costnomap N`: without the shared map) times N loads+stores in three places (ns per access, lower = better):
// the program's heap, a MAP_SHARED anonymous map, and a MAP_PRIVATE one.
// Build (static musl x86-64): musl-gcc -O2 -s -static -o bin/shm-x86 shm-x86.c
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>

static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e9 + t.tv_nsec;
}
static unsigned work(volatile unsigned *p, int n, int words) {
  unsigned s = 0;
  for (int i = 0; i < n; i++) {
    unsigned k = (unsigned)i % (unsigned)words;
    p[k] = p[k] * 33u + (unsigned)i;
    s += p[(k * 7u) % (unsigned)words];
  }
  return s;
}
int main(int argc, char **argv) {
  int n = argc > 2 ? atoi(argv[2]) : 2000000;
  int map = argc > 1 && strcmp(argv[1], "nomap") && strcmp(argv[1], "costnomap");
  volatile unsigned *sh = 0, *lo = 0;
  if (map) {
    // area L too (KUSER_SHARED_DATA's place in Wine): the L fast window ends below it
    lo = mmap((void *)0x7ffe0000, 1 << 16, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
    if (lo == MAP_FAILED) {
      printf("T shm FAIL mmap fixed\n");
      return 1;
    }
    sh = mmap(0, 1 << 16, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
    if (sh == MAP_FAILED) {
      printf("T shm FAIL mmap\n");
      return 1;
    }
  }
  // the heap and a private map (below the shared one in area H: the slow path when it exists)
  volatile unsigned *heap = calloc(4096, 4);
  volatile unsigned *pv = mmap(0, 1 << 16, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  char buf[256];
  for (int i = 0; i < 200; i++) snprintf(buf, sizeof buf, "%d-%s-%x", i, "abc", i * 77);
  double t0 = now();
  unsigned a = work(heap, n, 4096);
  double t1 = now();
  unsigned b = sh ? work(sh, n, 4096) : 0;
  double t2 = now();
  unsigned c = work(pv, n, 4096);
  double t3 = now();
  unsigned d = lo ? work(lo, n / 10, 4096) : 0, dref = 0;
  unsigned ref = 0;
  {
    static unsigned r[4096];
    ref = work(r, n, 4096);
    static unsigned r2[4096];
    dref = lo ? work(r2, n / 10, 4096) : 0;
  }
  int ok = a == ref && c == ref && (!sh || b == ref) && d == dref && !strcmp(buf, "199-abc-3bdb");
  printf("T shm %s heap %u shared %u private %u ref %u str %s\n", ok ? "OK" : "FAIL", a, b, c, ref, buf);
  if (argc > 1 && strstr(argv[1], "cost"))
    printf("COST n=%d ns/iter heap %.1f shared %.1f private %.1f\n", n, (t1 - t0) / n, (t2 - t1) / n, (t3 - t2) / n);
  return !ok;
}
