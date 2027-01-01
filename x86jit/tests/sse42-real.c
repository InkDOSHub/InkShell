// x86-64-v2 string scanning, the way real programs do it: SSE4.2 pcmpXstrX through intrinsics (a tokenizer, a
// substring search, a character-class counter, a whitespace trimmer), popcnt and crc32 via builtins, and glibc's
// own string functions (strcspn/strspn/strpbrk/strstr/strchr/strlen pick their SSE4.2 variants by CPUID).
#include <nmmintrin.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static const char *volatile TEXTV =
  "The quick brown fox, jumps over: the lazy dog; 42 times!\tTabs\tand  spaces, \"quotes\" and UTF-8 \xc3\xa9\xc3\xa8 "
  "bytes; a-z A-Z 0-9 ranges; needle in a haystack, needle again at the very end: needle";

// count tokens split by any of " ,.;:!\t" (equal any, implicit lengths, mask of separators)
static int tokens(const char *s) {
  const __m128i sep = _mm_setr_epi8(' ', ',', '.', ';', ':', '!', '\t', 0, 0, 0, 0, 0, 0, 0, 0, 0);
  int n = 0, in = 0;
  for (;;) {
    char buf[16] = {0};
    size_t l = strnlen(s, 16);
    memcpy(buf, s, l);
    __m128i v = _mm_loadu_si128((const __m128i *)buf);
    __m128i m = _mm_cmpistrm(sep, v, _SIDD_UBYTE_OPS | _SIDD_CMP_EQUAL_ANY | _SIDD_BIT_MASK);
    unsigned bits = (unsigned)_mm_cvtsi128_si32(m);
    for (size_t i = 0; i < l; i++) {
      int issep = (bits >> i) & 1;
      if (!issep && !in) n++;
      in = !issep;
    }
    if (l < 16) return n;
    s += 16;
  }
}
// first index of a needle (equal ordered, explicit lengths), done by hand like a strstr
static long find(const char *h, size_t hl, const char *nd, size_t nl) {
  char nb[16] = {0};
  memcpy(nb, nd, nl);
  __m128i N = _mm_loadu_si128((const __m128i *)nb);
  for (size_t i = 0; i < hl; ) {
    char hb[16] = {0};
    size_t l = hl - i < 16 ? hl - i : 16;
    memcpy(hb, h + i, l);
    int k = _mm_cmpestri(N, (int)nl, _mm_loadu_si128((const __m128i *)hb), (int)l,
                         _SIDD_UBYTE_OPS | _SIDD_CMP_EQUAL_ORDERED | _SIDD_LEAST_SIGNIFICANT);
    if (k < 16 && i + k + nl <= hl && memcmp(h + i + k, nd, nl) == 0) return (long)(i + k);
    if (k == 16) i += 16;
    else i += k ? k : 1;
  }
  return -1;
}
// letters/digits by ranges (signed and unsigned), negative polarity counts the rest
static void classes(const char *s, int *alpha, int *other, int *high) {
  const __m128i R = _mm_setr_epi8('a', 'z', 'A', 'Z', '0', '9', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  const __m128i H = _mm_setr_epi8(-128, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  *alpha = *other = *high = 0;
  size_t L = strlen(s);
  for (size_t i = 0; i < L; i += 16) {
    char b[16] = {0};
    size_t l = L - i < 16 ? L - i : 16;
    memcpy(b, s + i, l);
    __m128i v = _mm_loadu_si128((const __m128i *)b);
    unsigned a = _mm_cvtsi128_si32(_mm_cmpestrm(R, 6, v, (int)l, _SIDD_UBYTE_OPS | _SIDD_CMP_RANGES));
    unsigned o = _mm_cvtsi128_si32(
      _mm_cmpestrm(R, 6, v, (int)l, _SIDD_UBYTE_OPS | _SIDD_CMP_RANGES | _SIDD_MASKED_NEGATIVE_POLARITY));
    unsigned h = _mm_cvtsi128_si32(_mm_cmpestrm(H, 2, v, (int)l, _SIDD_SBYTE_OPS | _SIDD_CMP_RANGES));
    *alpha += __builtin_popcount(a);
    *other += __builtin_popcount(o);
    *high += __builtin_popcount(h);
  }
}
// last non-space (equal any, negative polarity, most significant index), 16-bit elements
static int lastword(const uint16_t *w, int n) {
  const __m128i sp = _mm_setr_epi16(' ', '\t', 0, 0, 0, 0, 0, 0);
  int idx = _mm_cmpestri(sp, 2, _mm_loadu_si128((const __m128i *)w), n,
                         _SIDD_UWORD_OPS | _SIDD_CMP_EQUAL_ANY | _SIDD_MASKED_NEGATIVE_POLARITY |
                           _SIDD_MOST_SIGNIFICANT);
  return idx;
}
// compare two strings (equal each, negative polarity: first difference), like strcmp
static int diffat(const char *a, const char *b) {
  __m128i A = _mm_loadu_si128((const __m128i *)a), B = _mm_loadu_si128((const __m128i *)b);
  int i = _mm_cmpistri(A, B, _SIDD_UBYTE_OPS | _SIDD_CMP_EQUAL_EACH | _SIDD_NEGATIVE_POLARITY);
  return i * 100 + _mm_cmpistrc(A, B, _SIDD_UBYTE_OPS | _SIDD_CMP_EQUAL_EACH | _SIDD_NEGATIVE_POLARITY) * 10 +
         _mm_cmpistrz(A, B, _SIDD_UBYTE_OPS | _SIDD_CMP_EQUAL_EACH | _SIDD_NEGATIVE_POLARITY);
}

// volatile: the compiler must not fold the glibc calls on constant strings; they run, as in a real program
static const char *volatile V[] = {",;:!", "ThE quick", "0123456789", "haystack", "Hello", "hELLo", "abcDEF", "ABCdxx",
                                   "abc", "abd", "needle", "end: needle", "zebra", " \t\n,;"};
int main(void) {
  const char *TEXT = TEXTV;
  int a, o, h;
  classes(TEXT, &a, &o, &h);
  printf("tokens %d\n", tokens(TEXT));
  printf("find needle %ld, again %ld, end %ld, none %ld\n", find(TEXT, strlen(TEXT), "needle", 6),
         find(TEXT + 140, strlen(TEXT + 140), "needle", 6), find(TEXT, strlen(TEXT), "end: needle", 11),
         find(TEXT, strlen(TEXT), "zebra", 5));
  printf("classes alpha %d other %d high %d\n", a, o, h);
  uint16_t w[8] = {'a', 'b', ' ', 'c', '\t', ' ', 0, 0};
  printf("lastword %d %d\n", lastword(w, 6), lastword(w, 2));
  char x[32] = "hello world, abc", y[32] = "hello wOrld, abc", z[32] = "hello";
  printf("diffat %d %d %d\n", diffat(x, y), diffat(x, x), diffat(x, z));
  uint32_t c = 0;
  for (const char *p = TEXT; *p; p++) c = _mm_crc32_u8(c, (uint8_t)*p);
  uint64_t c64 = _mm_crc32_u64(0xffffffff, 0x0123456789abcdefull);
  printf("crc32c %08x %08llx popcnt %d\n", c, (unsigned long long)c64, __builtin_popcountll(0xf0f0f0f0f0f0ull));
  // glibc's own string functions (SSE4.2 variants when CPUID offers SSE4.2)
  printf("strcspn %zu strspn %zu strpbrk %td strstr %td strchr %td strrchr %td strlen %zu\n", strcspn(TEXT, V[0]),
         strspn(TEXT, V[1]), strpbrk(TEXT, V[2]) - TEXT, strstr(TEXT, V[3]) - TEXT, strchr(TEXT, '"') - TEXT,
         strrchr(TEXT, ':') - TEXT, strlen(TEXT));
  printf("strcasecmp %d %d strncasecmp %d strcmp %d strncmp %d memcmp %d\n", strcasecmp(V[4], V[5]),
         strcasecmp(V[6], V[7]) < 0, strncasecmp(V[6], V[7], 4), strcmp(V[8], V[9]) < 0, strncmp(V[10], V[11], 3),
         memcmp(TEXT, TEXT + 1, 8) > 0);
  // a word count over the whole text with strspn/strcspn, the way a tokenizer in C does it
  int words = 0;
  for (const char *p = TEXT; *p;) {
    p += strspn(p, V[13]);
    if (!*p) break;
    words++;
    p += strcspn(p, V[13]);
  }
  printf("words %d strstr needle %td end %td none %d\n", words, strstr(TEXT, V[10]) - TEXT, strstr(TEXT, V[11]) - TEXT,
         strstr(TEXT, V[12]) == NULL);
  return 0;
}
