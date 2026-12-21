// PERF-GAME test shim (MIT, own code): bcmp/memcmp comparing 8 bytes at a time, for LD_PRELOAD in the guest.
// musl's memcmp is a byte loop (8 aarch64 instructions per byte); the Vulkan ICD (libvulkan_kw.so) calls bcmp over
// all mapped memory every frame to find what changed, and GZDoom spent 98% of its CPU there (PERF-GAME profile).
// Freestanding: no libc; built with clang --target=aarch64-linux-musl -nostdlib -shared.
typedef unsigned long u64;
typedef unsigned long size_t;
static inline u64 ld8(const unsigned char *p) { u64 v; __builtin_memcpy(&v, p, 8); return v; }
int memcmp(const void *a, const void *b, size_t n) {
  const unsigned char *x = a, *y = b;
  while (n >= 32) {
    if ((ld8(x) ^ ld8(y)) | (ld8(x + 8) ^ ld8(y + 8)) | (ld8(x + 16) ^ ld8(y + 16)) | (ld8(x + 24) ^ ld8(y + 24))) break;
    x += 32; y += 32; n -= 32;
  }
  while (n >= 8 && ld8(x) == ld8(y)) { x += 8; y += 8; n -= 8; }
  for (; n; n--, x++, y++) if (*x != *y) return *x - *y;
  return 0;
}
int bcmp(const void *a, const void *b, size_t n) {
  const unsigned char *x = a, *y = b;
  while (n >= 32) {
    if ((ld8(x) ^ ld8(y)) | (ld8(x + 8) ^ ld8(y + 8)) | (ld8(x + 16) ^ ld8(y + 16)) | (ld8(x + 24) ^ ld8(y + 24))) return 1;
    x += 32; y += 32; n -= 32;
  }
  while (n >= 8) { if (ld8(x) != ld8(y)) return 1; x += 8; y += 8; n -= 8; }
  for (; n; n--, x++, y++) if (*x != *y) return 1;
  return 0;
}
