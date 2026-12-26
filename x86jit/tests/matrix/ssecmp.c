// x86-matrix: cmpss/cmpsd/cmpps/cmppd (0f c2), every predicate, with NaN, infinities, signed zeros and a denormal.
#include <emmintrin.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
static volatile double V[] = {0.0, -0.0, 1.0, -1.5, INFINITY, -INFINITY, NAN, 5e-324};
#define N (int)(sizeof V / sizeof V[0])
static unsigned h = 2166136261u;
static void mix(const void *p, int n) {
  const unsigned char *b = p;
  for (int i = 0; i < n; i++) h = (h ^ b[i]) * 16777619u;
}
int main(void) {
  for (int i = 0; i < N; i++)
    for (int j = 0; j < N; j++) {
      __m128d a = _mm_set_pd(3.0, V[i]), b = _mm_set_pd(V[j], V[j]);
      __m128 fa = _mm_set_ps(2.f, (float)V[j], 1.f, (float)V[i]), fb = _mm_set_ps((float)V[i], 2.f, (float)V[j], (float)V[j]);
      __m128d r[8] = {_mm_cmpeq_sd(a, b), _mm_cmplt_sd(a, b), _mm_cmple_sd(a, b), _mm_cmpunord_sd(a, b),
                      _mm_cmpneq_sd(a, b), _mm_cmpnlt_sd(a, b), _mm_cmpnle_sd(a, b), _mm_cmpord_sd(a, b)};
      __m128d q[8] = {_mm_cmpeq_pd(a, b), _mm_cmplt_pd(a, b), _mm_cmple_pd(a, b), _mm_cmpunord_pd(a, b),
                      _mm_cmpneq_pd(a, b), _mm_cmpnlt_pd(a, b), _mm_cmpnle_pd(a, b), _mm_cmpord_pd(a, b)};
      __m128 s[8] = {_mm_cmpeq_ss(fa, fb), _mm_cmplt_ss(fa, fb), _mm_cmple_ss(fa, fb), _mm_cmpunord_ss(fa, fb),
                     _mm_cmpneq_ss(fa, fb), _mm_cmpnlt_ss(fa, fb), _mm_cmpnle_ss(fa, fb), _mm_cmpord_ss(fa, fb)};
      __m128 t[8] = {_mm_cmpeq_ps(fa, fb), _mm_cmplt_ps(fa, fb), _mm_cmple_ps(fa, fb), _mm_cmpunord_ps(fa, fb),
                     _mm_cmpneq_ps(fa, fb), _mm_cmpnlt_ps(fa, fb), _mm_cmpnle_ps(fa, fb), _mm_cmpord_ps(fa, fb)};
      mix(r, sizeof r); mix(q, sizeof q); mix(s, sizeof s); mix(t, sizeof t);
    }
  printf("ssecmp %d pairs hash %08x\n", N * N, h);
  return 0;
}
