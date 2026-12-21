// JIT-BRIEF guest shim (MIT): aarch64 Linux, no libc. Prints "B <id> <iters> <ns>" lines.
typedef unsigned long long u64;
extern void run_benches(void);
static long sc(long n, long a, long b, long c) {
  register long x8 __asm__("x8") = n, x0 __asm__("x0") = a, x1 __asm__("x1") = b, x2 __asm__("x2") = c;
  __asm__ volatile("svc 0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2) : "memory");
  return x0;
}
u64 now_ns(void) { struct { long s, ns; } t; sc(113, 1, (long)&t, 0); return (u64)t.s * 1000000000ull + (u64)t.ns; } // clock_gettime(CLOCK_MONOTONIC)
static int dec(char *o, u64 v) { char t[24]; int n = 0; do { t[n++] = '0' + v % 10; v /= 10; } while (v); for (int i = 0; i < n; i++) o[i] = t[n - 1 - i]; return n; }
void report(int id, u64 iters, u64 ns, u64 sum) {
  char b[96]; int k = 0; b[k++] = 'B'; b[k++] = ' '; k += dec(b + k, id); b[k++] = ' '; k += dec(b + k, iters); b[k++] = ' '; k += dec(b + k, ns); b[k++] = '\n';
  (void)sum; sc(64, 1, (long)b, k);
}
void _start(void) { run_benches(); sc(93, 0, 0, 0); for (;;) ; }
