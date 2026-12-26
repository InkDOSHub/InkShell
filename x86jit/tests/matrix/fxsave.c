// x86-matrix: fxsave/fxrstor keep xmm registers and MXCSR; ldmxcsr/stmxcsr round-trip (glibc's lazy-binding trampoline
// uses fxsave when CPUID has FXSR and no XSAVE, as x86jit reports).
#include <stdio.h>
#include <string.h>
static unsigned char area[512] __attribute__((aligned(16)));
int main(void) {
  unsigned in = 0x1f80 | (1 << 15) | (3 << 13), out = 0, saved = 0, after = 0; // FZ + round toward zero
  double x = 1.25, y = 0;
  __asm__ volatile("ldmxcsr %0" ::"m"(in));
  __asm__ volatile("stmxcsr %0" : "=m"(out));
  __asm__ volatile("movsd %1, %%xmm7\n fxsave %0" : "=m"(area) : "m"(x) : "xmm7");
  memcpy(&saved, area + 24, 4);
  unsigned def = 0x1f80;
  __asm__ volatile("ldmxcsr %0\n xorpd %%xmm7, %%xmm7" ::"m"(def) : "xmm7");
  __asm__ volatile("fxrstor %1\n movsd %%xmm7, %0" : "=m"(y) : "m"(area) : "xmm7");
  __asm__ volatile("stmxcsr %0" : "=m"(after));
  __asm__ volatile("ldmxcsr %0" ::"m"(def));
  unsigned long long yb;
  memcpy(&yb, &y, 8); // the bits, not %g: printf's float path uses x87 fnstcw, outside what this row checks
  printf("mxcsr %04x saved %04x after %04x xmm7 %016llx\n", out, saved, after, yb);
  return 0;
}
