// JIT-BRIEF microbenches (MIT, own code). One C source, built three ways by .github/workflows/jit-cost.yml:
//   guest:  aarch64 static, freestanding (shim-guest.c), run inside the page's Linux under the engine's JIT
//   wasm:   wasm32 (no libc), run by the same browser page as plain WebAssembly (the catalog's model)
//   native: the CI runner's own build (shim-native.c), x86-64; plus the aarch64 binary on an arm64 runner
// Each bench doubles its iteration count until one run takes >= 0.4 s, then reports ns per iteration.
// Classes: plain ALU loop, load/store, byte loop (memcmp-like), atomic add (ldaxr/stlxr), atomic load (ldar),
// call/return, indirect call, unpredictable branch.
typedef unsigned long long u64;
typedef unsigned int u32;
extern u64 now_ns(void);
extern void report(int id, u64 iters, u64 ns, u64 sum);

static volatile u32 sink;
#define NOINL __attribute__((noinline))

static u64 b_alu(u64 n) { u64 s = 1; for (u64 i = 0; i < n; i++) s = s * 31 + (i ^ (s >> 3)); return s; }

static u32 arr[16384];
static u64 b_mem(u64 n) { u64 s = 0; for (u64 i = 0; i < n; i++) { u32 j = (u32)(i * 7) & 16383; arr[(u32)i & 16383] = arr[j] + (u32)i; s += arr[j]; } return s; }

static unsigned char ba[4096], bb[4096];
static u64 b_bytes(u64 n) { // n bytes compared, byte by byte, like musl's C memcmp
  u64 s = 0;
  for (u64 k = 0; k < n; k += 4096) { const volatile unsigned char *x = ba, *y = bb; for (u32 i = 0; i < 4096; i++) if (x[i] != y[i]) { s += i; break; } s++; }
  return s;
}

static u32 at;
static u64 b_atomic_add(u64 n) { for (u64 i = 0; i < n; i++) __atomic_fetch_add(&at, 1, __ATOMIC_ACQ_REL); return at; }
static u64 b_atomic_load(u64 n) { u64 s = 0; for (u64 i = 0; i < n; i++) s += __atomic_load_n(&at, __ATOMIC_ACQUIRE); return s; }

NOINL static u64 f0(u64 x) { return x * 3 + 1; }
static u64 b_call(u64 n) { u64 s = 0; for (u64 i = 0; i < n; i++) s = f0(s ^ i); return s; }

NOINL static u64 g0(u64 x) { return x + 1; } NOINL static u64 g1(u64 x) { return x ^ 7; } NOINL static u64 g2(u64 x) { return x * 5; } NOINL static u64 g3(u64 x) { return x >> 1; }
NOINL static u64 g4(u64 x) { return x - 3; } NOINL static u64 g5(u64 x) { return x | 9; } NOINL static u64 g6(u64 x) { return x * 3; } NOINL static u64 g7(u64 x) { return ~x; }
static u64 (*volatile tbl[8])(u64) = { g0, g1, g2, g3, g4, g5, g6, g7 };
static u64 b_indirect(u64 n) { u64 s = 0; for (u64 i = 0; i < n; i++) s = tbl[(s + i) & 7](s); return s; }

static u64 b_branch(u64 n) { u64 s = 0, r = 12345; for (u64 i = 0; i < n; i++) { r = r * 6364136223846793005ull + 1442695040888963407ull; if ((r >> 33) & 1) s += i; else s ^= i; } return s; }

static u64 (*const benches[])(u64) = { b_alu, b_mem, b_bytes, b_atomic_add, b_atomic_load, b_call, b_indirect, b_branch };

void run_benches(void) {
  for (u32 i = 0; i < 4096; i++) { ba[i] = (unsigned char)i; bb[i] = (unsigned char)i; }
  for (int id = 0; id < 8; id++) {
    u64 n = 4096, t = 0, s = 0;
    for (;;) { u64 t0 = now_ns(); s = benches[id](n); t = now_ns() - t0; if (t >= 400000000ull || n >= (1ull << 34)) break; n *= 2; }
    sink = (u32)s;
    report(id, n, t, s);
  }
}
