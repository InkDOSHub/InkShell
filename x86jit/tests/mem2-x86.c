// X86-WINE-MEM2 step 1: Wine's memory pattern, one line per fact, no addresses. tests/mem2.mjs runs it natively,
// under run-node with X86_MEM=wine (must print the same lines) and under run-node without it (must print what x86jit
// printed before the change). The order is Wine's (dlls/ntdll/unix/virtual.c virtual_init): probe the top of the
// address space with MAP_FIXED_NOREPLACE from 2^63 down, reserve the free part of 0x10000 .. 8 GB with PROT_NONE
// (halving each failed range), then mmap(NULL) a 1 MB block, then map KUSER_SHARED_DATA at 0x7ffe0000.
#define _GNU_SOURCE
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
#ifndef MAP_FIXED_NOREPLACE
#define MAP_FIXED_NOREPLACE 0x100000
#endif
#define K64 0x10000UL
#define MB (1UL << 20)
static const char *says(int x) { return x ? "yes" : "no"; }
static const char *res(void *p) {
  static char b[32];
  if (p == MAP_FAILED) snprintf(b, sizeof b, "errno %d", errno);
  else snprintf(b, sizeof b, "ok");
  return b;
}
static void *noreplace(uintptr_t a, size_t n, int prot) {
  return mmap((void *)a, n, prot, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE | MAP_NORESERVE, -1, 0);
}
static void *anon(void *a, size_t n, int prot, int fixed) {
  return mmap(a, n, prot, MAP_PRIVATE | MAP_ANONYMOUS | (fixed ? MAP_FIXED : 0), -1, 0);
}
static int zero(const char *p, size_t n) {
  for (size_t i = 0; i < n; i += 4096) if (p[i] || p[i + 4095]) return 0;
  return 1;
}
// Wine's reserve_area: keep the whole range if it is free, else try each half
static unsigned long reserved;
static void reserve(uintptr_t a, uintptr_t e) {
  size_t n = e - a;
  if (!n) return;
  if (noreplace(a, n, PROT_NONE) != MAP_FAILED) {
    reserved += n;
    return;
  }
  n = (n / 2) & ~(K64 - 1);
  if (n) {
    reserve(a, a + n);
    reserve(a + n, e);
  }
}
int main(void) {
  // brk first (Wine's reserve could take the room after a non-PIE program's heap)
  char *b0 = sbrk(0), *b1 = sbrk(K64);
  printf("brk grows by 64 KB: %s\n", says(b1 == b0 && sbrk(0) == b0 + K64));
  printf("new heap reads zero: %s\n", says(b1 != (void *)-1 && zero(b1, K64)));
  // the top of the address space: the first address that maps or gives EEXIST (Wine's get_host_addr_space_limit)
  uintptr_t top = 0;
  for (uintptr_t a = 1UL << 63; a >> 32; a >>= 1) {
    void *r = noreplace(a, 4096, PROT_NONE);
    if (r != MAP_FAILED) munmap(r, 4096);
    if (r != MAP_FAILED || errno == EEXIST) {
      top = a << 1;
      break;
    }
  }
  printf("top probe finds a limit above 8 GB: %s\n", says(top > 0x200000000UL));
  // a mapping already in use keeps its data through a NOREPLACE try on it
  char *p = anon(0, 4 * K64, PROT_READ | PROT_WRITE, 0);
  memset(p, 0x55, 4 * K64);
  printf("noreplace on a used range: %s\n", res(noreplace((uintptr_t)p, K64, PROT_READ)));
  printf("used range kept: %s\n", says(p[0] == 0x55 && p[4 * K64 - 1] == 0x55));
  // munmap, then the same size again: Linux's top-down allocator gives the hole back
  munmap(p, 4 * K64);
  char *q = anon(0, 4 * K64, PROT_READ | PROT_WRITE, 0);
  printf("mmap(NULL) after munmap reuses the range: %s\n", says(q == p));
  printf("reused range reads zero: %s\n", says(q != MAP_FAILED && zero(q, 4 * K64)));
  // a dirty range mapped again PROT_NONE, then made accessible: zero (a new anonymous map)
  memset(q, 0x77, 4 * K64);
  void *r = anon(q, 4 * K64, PROT_NONE, 1);
  int pr = mprotect(q, 4 * K64, PROT_READ | PROT_WRITE);
  printf("PROT_NONE over a dirty range, then mprotect: %s %d, reads zero: %s\n", res(r), pr, says(zero(q, 4 * K64)));
  // mprotect keeps the data
  memset(q, 0x66, 4 * K64);
  mprotect(q, 4 * K64, PROT_NONE);
  mprotect(q, 4 * K64, PROT_READ | PROT_WRITE);
  printf("mprotect NONE then RW keeps data: %s\n", says(q[0] == 0x66 && q[4 * K64 - 1] == 0x66));
  // Wine's low reserve
  reserve(0x10000, 0x200000000UL);
  printf("low reserve took more than 64 MB: %s\n", says(reserved > 64 * MB));
  // the 1 MB view block: an mmap without an address after the reserve (stop 4)
  char *vb = anon(0, MB, PROT_READ | PROT_WRITE, 0);
  printf("mmap(NULL) 1 MB after the low reserve: %s\n", res(vb));
  if (vb != MAP_FAILED) {
    printf("view block reads zero: %s\n", says(zero(vb, MB)));
    printf("view block above 4 GB: %s\n", says((uintptr_t)vb >= 0x100000000UL));
    memset(vb, 0x11, MB);
  }
  // KUSER_SHARED_DATA: MAP_FIXED over Wine's own reserve at 0x7ffe0000
  volatile unsigned *us = anon((void *)0x7ffe0000UL, 4096, PROT_READ | PROT_WRITE, 1);
  printf("MAP_FIXED at 0x7ffe0000: %s\n", res((void *)us));
  if ((void *)us != MAP_FAILED) {
    printf("at the address asked: %s\n", says((uintptr_t)us == 0x7ffe0000UL));
    us[1] = 0x12345678;
    printf("KUSER write and read back: %s\n", says(us[1] == 0x12345678 && us[0] == 0));
  }
  // a commit inside the reserve (Wine maps its views there with MAP_FIXED)
  char *c = anon((void *)0x40000000UL, 16 * K64, PROT_READ | PROT_WRITE, 1);
  printf("MAP_FIXED commit inside the reserve: %s\n", res(c));
  if (c != MAP_FAILED) {
    printf("commit reads zero: %s\n", says(zero(c, 16 * K64)));
    memset(c, 0x22, 16 * K64);
    munmap(c, 16 * K64);
    printf("noreplace there after munmap: %s\n", res(noreplace(0x40000000UL, 16 * K64, PROT_READ | PROT_WRITE)));
    printf("reads zero again: %s\n", says(zero(c, 16 * K64)));
  }
  // many mmap(NULL) after the reserve: 64 x 1 MB, each zero
  int ok = 0;
  for (int i = 0; i < 64; i++) {
    char *m = anon(0, MB, PROT_READ | PROT_WRITE, 0);
    if (m == MAP_FAILED) break;
    ok += zero(m, MB);
    memset(m, 0x33, MB);
  }
  printf("64 more 1 MB maps, zero: %d\n", ok);
  printf("view block kept: %s\n", says(vb != MAP_FAILED && vb[0] == 0x11 && vb[MB - 1] == 0x11));
  return 0;
}
