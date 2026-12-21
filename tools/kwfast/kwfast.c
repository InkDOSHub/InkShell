/* InkShell (MIT): memcmp/bcmp that compare 8 bytes per step. musl's C memcmp goes byte by byte, which the engine's
 * JIT runs at ~8 guest instructions per byte; the Vulkan driver (libvulkan_kw.so) compares whole mapped buffers with
 * it on each flush. Loaded with LD_PRELOAD. */
typedef __SIZE_TYPE__ size_t;
typedef __UINT64_TYPE__ uint64_t;
typedef uint64_t __attribute__((may_alias, aligned(1))) u64u;
static inline int diff8(uint64_t x, uint64_t y) { x = __builtin_bswap64(x); y = __builtin_bswap64(y); return x < y ? -1 : 1; }
int memcmp(const void *a, const void *b, size_t n)
{
	const unsigned char *l = a, *r = b;
	while (n >= 32) {
		uint64_t x0 = *(const u64u *)l, y0 = *(const u64u *)r, x1 = *(const u64u *)(l + 8), y1 = *(const u64u *)(r + 8);
		uint64_t x2 = *(const u64u *)(l + 16), y2 = *(const u64u *)(r + 16), x3 = *(const u64u *)(l + 24), y3 = *(const u64u *)(r + 24);
		if ((x0 ^ y0) | (x1 ^ y1) | (x2 ^ y2) | (x3 ^ y3)) {
			if (x0 != y0) return diff8(x0, y0);
			if (x1 != y1) return diff8(x1, y1);
			if (x2 != y2) return diff8(x2, y2);
			return diff8(x3, y3);
		}
		l += 32; r += 32; n -= 32;
	}
	while (n >= 8) {
		uint64_t x = *(const u64u *)l, y = *(const u64u *)r;
		if (x != y) return diff8(x, y);
		l += 8; r += 8; n -= 8;
	}
	for (; n; n--, l++, r++)
		if (*l != *r) return *l - *r;
	return 0;
}
int bcmp(const void *a, const void *b, size_t n) { return memcmp(a, b, n); }
