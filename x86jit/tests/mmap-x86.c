// PROTON-P1: mmap's MAP_FIXED_NOREPLACE as Linux answers it. Wine reserves its low area with it (halving the range on
// each failure); a used range must give EEXIST and stay as it was. Prints one line per case, without addresses; the
// test compares with the same program run natively.
#define _GNU_SOURCE
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#ifndef MAP_FIXED_NOREPLACE
#define MAP_FIXED_NOREPLACE 0x100000
#endif
#define K64 0x10000UL
static int g_data = 1234; // in the program's image
static const char *res(void *p, void *want) {
  static char b[64];
  if (p == MAP_FAILED) snprintf(b, sizeof b, "errno %d", errno);
  else snprintf(b, sizeof b, "%s", p == want ? "at the address asked" : "ELSEWHERE");
  return b;
}
static void *noreplace(uintptr_t a, size_t n, int prot) {
  return mmap((void *)a, n, prot, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE | MAP_NORESERVE, -1, 0);
}
// Wine's reserve_area: try the whole range, else each half
static int reserved;
static void reserve(uintptr_t a, uintptr_t e) {
  size_t n = e - a;
  if (!n) return;
  if (noreplace(a, n, PROT_NONE) != MAP_FAILED) {
    reserved++;
    munmap((void *)a, n);
    return;
  }
  n = (n / 2) & ~(K64 - 1);
  if (n) {
    reserve(a, a + n);
    reserve(a + n, e);
  }
}
int main(void) {
  int local = 5;
  uintptr_t img = (uintptr_t)&g_data & ~0xfffUL, stk = (uintptr_t)&local & ~0xfffUL;
  printf("noreplace on the program's data: %s\n", res(noreplace(img, 4096, PROT_READ), (void *)img));
  printf("noreplace on the stack: %s\n", res(noreplace(stk, 4096, PROT_READ), (void *)stk));
  printf("data and stack kept: %d %d\n", g_data, local);
  // a free range: map, unmap, then ask for it again
  char *p = mmap(0, 4 * K64, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  memset(p, 0x55, 4 * K64);
  printf("noreplace on a mapped range: %s\n", res(noreplace((uintptr_t)p, K64, PROT_READ), p));
  printf("noreplace half over a mapped range: %s\n", res(noreplace((uintptr_t)p - K64, 2 * K64, PROT_READ), 0));
  printf("mapped range kept: %d\n", p[0] == 0x55 && p[4 * K64 - 1] == 0x55);
  munmap(p, 4 * K64);
  char *r = noreplace((uintptr_t)p, 4 * K64, PROT_READ | PROT_WRITE);
  printf("noreplace after munmap: %s\n", res(r, p));
  // an mmap without an address must not land on a fixed map (r is where the next one would go in x86jit's window)
  char *below = noreplace((uintptr_t)p - 4 * K64, 4 * K64, PROT_READ | PROT_WRITE);
  printf("noreplace below it: %s\n", res(below, p - 4 * K64));
  if (below != MAP_FAILED) memset(below, 0x66, 4 * K64);
  if (r != MAP_FAILED) memset(r, 0x77, 4 * K64);
  int over = 0;
  for (int i = 0; i < 8; i++) {
    char *q = mmap(0, K64, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (q == MAP_FAILED) { printf("mmap %d: errno %d\n", i, errno); break; }
    if (q + K64 > p - 4 * K64 && q < p + 4 * K64) over++;
    memset(q, 0x11, K64);
  }
  printf("mmaps on the fixed maps: %d\n", over);
  printf("fixed maps kept: %d %d\n", below != MAP_FAILED && below[0] == 0x66 && below[4 * K64 - 1] == 0x66,
         r != MAP_FAILED && r[0] == 0x77 && r[4 * K64 - 1] == 0x77);
  // Wine's reserve of a range that holds the program's image: only the free parts, the program still runs
  reserved = 0;
  reserve(img - 16 * K64 > K64 ? (img & ~(K64 - 1)) - 16 * K64 : K64, (img & ~(K64 - 1)) + 16 * K64);
  printf("reserve around the program: some parts reserved %d, program kept %d\n", reserved > 0, g_data == 1234);
  // addresses no window holds: Linux's answer for a 47-bit space is ENOMEM above it
  printf("noreplace at 2^63: %s\n", res(noreplace(1UL << 63, 4096, PROT_NONE), 0));
  return 0;
}
