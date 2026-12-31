/* X86-LSE2 stress: NT threads add to unaligned counters inside one 16-byte granule:
   a 32-bit counter at offset 3 by a CASAL loop, a 64-bit one at offset 7 by LDADDAL,
   an 8-bit one at offset 15 by LDADDALB. Exact totals expected; bytes 0..2 untouched. */
#include <pthread.h>
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
static unsigned char g[64] __attribute__((aligned(16)));
static long N;
static void *work(void *a) {
  (void)a;
  uint32_t *c32 = (uint32_t *)(g + 3);
  uint64_t *c64 = (uint64_t *)(g + 7);
  unsigned char *c8 = g + 15;
  for (long i = 0; i < N; i++) {
    uint32_t old, cur;
    __asm__ volatile("ldar %w0, [%1]" : "=r"(old) : "r"(c32) : "memory");
    for (;;) {
      cur = old;
      uint32_t nw = old + 1;
      __asm__ volatile("casal %w0, %w2, [%1]" : "+r"(cur) : "r"(c32), "r"(nw) : "memory");
      if (cur == old) break;
      old = cur;
    }
    uint64_t one = 1, o64; uint32_t b1 = 1, o8;
    __asm__ volatile("ldaddal %2, %0, [%1]" : "=r"(o64) : "r"(c64), "r"(one) : "memory");
    __asm__ volatile("ldaddalb %w2, %w0, [%1]" : "=r"(o8) : "r"(c8), "r"(b1) : "memory");
  }
  return 0;
}
int main(int argc, char **argv) {
  int nt = argc > 1 ? atoi(argv[1]) : 2;
  N = argc > 2 ? atol(argv[2]) : 100000;
  pthread_t th[16];
  for (int i = 0; i < nt; i++) pthread_create(&th[i], 0, work, 0);
  for (int i = 0; i < nt; i++) pthread_join(th[i], 0);
  uint32_t c32; uint64_t c64; __builtin_memcpy(&c32, g + 3, 4); __builtin_memcpy(&c64, g + 7, 8);
  unsigned long want = (unsigned long)nt * N;
  int ok = c32 == (uint32_t)want && c64 == want && g[15] == (unsigned char)want && !g[0] && !g[1] && !g[2];
  printf("STRESS threads=%d per=%ld c32=%u c64=%llu c8=%u want=%lu %s\n", nt, N, c32, (unsigned long long)c64, g[15], want, ok ? "EXACT" : "WRONG");
  return !ok;
}
