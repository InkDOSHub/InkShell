/* X86-WEBKIT-MEM: a live x86 process of a given size, for the browser memory tests (tests/x86run-mem.mjs, worker-mem.mjs).
   memhold MB S: maps MB megabytes, fills them (musl memset: rep stosq), copies the first half onto the second (memcpy:
   rep movsq), prints "memhold: ready" and sleeps S seconds. MIT. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

int main(int argc, char **argv) {
  size_t mb = argc > 1 ? (size_t)atoi(argv[1]) : 20;
  int s = argc > 2 ? atoi(argv[2]) : 0;
  size_t n = mb << 20;
  char *v = mmap(0, n, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (v == MAP_FAILED) return printf("memhold: map failed\n"), 1;
  memset(v, 1, n);
  memcpy(v + n / 2, v, n / 2);
  printf("memhold: ready %zu MB, sum %d\n", mb, v[0] + v[n - 1]);
  fflush(stdout);
  if (s) sleep(s);
  return 0;
}
