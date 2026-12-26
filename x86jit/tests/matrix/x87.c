// x86-matrix X86-X87: long double through glibc (x87 code in libc, libm and the program itself).
// "ld": arithmetic, strtold, printf %Lf, libm long-double functions, fenv (fnstcw/fldcw, fnstenv/fldenv), conversions;
// printed to 6 digits, which f64 inside x86jit keeps. "copy": fldt/fstpt copies of 80-bit constants must stay exact
// (x86jit keeps the 10 loaded bytes until arithmetic writes the register). "threads": each thread keeps its own x87
// control word (rounding) across thread switches.
#include <fenv.h>
#include <pthread.h>
#include <sched.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void bytes(const char *name, volatile long double *p) {
  unsigned char b[10];
  memcpy(b, (const void *)p, 10);
  printf("%s", name);
  for (int i = 9; i >= 0; i--) printf("%02x", b[i]);
  printf("\n");
}

static int ld(void) {
  volatile long double a = strtold("2.5", 0), b = 3.25L, c = -0.0L;
  long double x = a * b + 1, y = x / 7, z = sqrtl(x);
  printf("arith %.6Lf %.6Lf %.6Lf %.6Lf\n", x, y, z, a - b * 2);
  printf("libm %.6Lf %.6Lf %.6Lf %.6Lf %.6Lf\n", expl(1.0L), logl(10.0L), atan2l(1.0L, 2.0L), powl(2.0L, 0.5L), fabsl(-a));
  printf("round %ld %ld %.1Lf %.1Lf\n", lrintl(x), lroundl(-2.5L), floorl(-x), ceill(y));
  printf("cmp %d %d %d %d\n", a < b, a == 2.5L, c == 0.0L, signbit(c) != 0);
  printf("conv %lld %llu %.6Lf %d\n", (long long)(x * 1000), (unsigned long long)(b * 1e6L), (long double)(1LL << 40),
         (int)(short)(-a * 100));
  int r0 = fegetround();
  fesetround(FE_DOWNWARD);
  long double d = 1.0L / 3;
  fesetround(FE_UPWARD);
  long double u = 1.0L / 3;
  fesetround(r0);
  printf("fenv %d %d\n", r0 == FE_TONEAREST, d < u);
  fenv_t env;
  fegetenv(&env);
  fesetround(FE_TOWARDZERO);
  fesetenv(&env);
  printf("fenv2 %d %.3f %g\n", fegetround() == FE_TONEAREST, 2.0 / 3, 1e300 * 10);
  return 0;
}

static int copy(void) {
  static const long double k[] = {1.0L / 3, 0x1.23456789abcdef0p+100L, -0x1.fffffffffffffffep-16000L, 3.14159265358979323846264L};
  volatile long double v[4];
  for (int i = 0; i < 4; i++) v[i] = k[i];  // fldt + fstpt
  volatile long double t = v[0];
  v[0] = v[3];
  v[3] = t;
  bytes("k0 ", &v[3]);
  bytes("k1 ", &v[1]);
  bytes("k2 ", &v[2]);
  bytes("k3 ", &v[0]);
  return 0;
}

static void *rounder(void *arg) {
  int mode = arg ? FE_UPWARD : FE_DOWNWARD, bad = 0;
  fesetround(mode);
  for (int i = 0; i < 200; i++) {
    volatile long double one = 1, three = 3, q = one / three;
    unsigned short cw;
    __asm__ volatile("fnstcw %0" : "=m"(cw));
    if (fegetround() != mode || ((cw >> 10) & 3) != (arg ? 2 : 1)) bad++;
    if ((q * three > one) != (arg != 0) && q * three != one) bad++;
    sched_yield();
  }
  return (void *)(long)bad;
}
static int threads(void) {
  pthread_t a, b;
  void *ra, *rb;
  pthread_create(&a, 0, rounder, 0);
  pthread_create(&b, 0, rounder, (void *)1);
  pthread_join(a, &ra);
  pthread_join(b, &rb);
  printf("threads bad %ld %ld, main round %d\n", (long)ra, (long)rb, fegetround() == FE_TONEAREST);
  return 0;
}

int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "copy")) return copy();
  if (argc > 1 && !strcmp(argv[1], "threads")) return threads();
  return ld();
}
