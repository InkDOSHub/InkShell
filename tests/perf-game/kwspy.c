// PERF-GAME test shim (MIT, own code): which Vulkan buffers the ICD scans and how much of each it sends, per frame.
// LD_PRELOAD in the guest, freestanding (no libc), aarch64 only. Built like kwcmp.c.
//  - memcmp/bcmp: kwcmp.c's 8-bytes-at-a-time compare; every call over more than 4 KiB is counted by (pointer, length):
//    the ICD's send_diff_range() starts with one memcmp over each touched buffer's range (merge_read() uses 4 KiB blocks)
//  - sendmsg: passed to musl's; the ICD's messages are read on the way: vkCreateBuffer (id, size, usage) is logged,
//    writeBuffer adds its byte count to the buffer id, present ends a frame
// Log (KWSPY_LOG, default /tmp/kwspy.txt), one line each:
//    C <json of vkCreateBuffer>      at creation
//    F <frame>                       at each present, then the frame's counters:
//    S <pointer hex> <length> <calls>   memcmp calls over 4 KiB
//    W <buffer id> <bytes> <messages>   writeBuffer messages
typedef unsigned long u64;
typedef unsigned long size_t;
typedef long ssize_t;
struct iovec { void *base; size_t len; };
// musl's msghdr (aarch64)
struct msghdr { void *name; unsigned namelen; struct iovec *iov; int iovlen, pad1; void *control; unsigned controllen, pad2; int flags; };

extern void *dlsym(void *, const char *);

static long sys6(long n, long a, long b, long c, long d, long e, long f) {
  register long x8 __asm__("x8") = n, x0 __asm__("x0") = a, x1 __asm__("x1") = b, x2 __asm__("x2") = c, x3 __asm__("x3") = d, x4 __asm__("x4") = e, x5 __asm__("x5") = f;
  __asm__ volatile("svc 0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3), "r"(x4), "r"(x5) : "memory");
  return x0;
}

static inline u64 ld8(const unsigned char *p) { u64 v; __builtin_memcpy(&v, p, 8); return v; }

#define NS 512
#define NW 1024
static struct { const void *p; u64 n, bytes, calls; } scans[NS];
static struct { u64 id, bytes, msgs; } writes[NW];
static int log_fd = -2;
static u64 frame;
static volatile int busy; // a frame dump in progress: counters are dropped meanwhile (a measurement tool)

static void count_scan(const void *p, size_t n) {
  if (n <= 4096 || busy) return;
  u64 h = ((u64)p >> 6) * 0x9E3779B97F4A7C15ull;
  for (int k = 0; k < NS; k++) {
    int i = (int)((h + k) % NS);
    if (scans[i].p == p && scans[i].n == n) { scans[i].bytes += n; scans[i].calls++; return; }
    if (!scans[i].p) { scans[i].p = p; scans[i].n = n; scans[i].bytes = n; scans[i].calls = 1; return; }
  }
}

int memcmp(const void *a, const void *b, size_t n) {
  count_scan(a, n);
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
  count_scan(a, n);
  const unsigned char *x = a, *y = b;
  while (n >= 32) {
    if ((ld8(x) ^ ld8(y)) | (ld8(x + 8) ^ ld8(y + 8)) | (ld8(x + 16) ^ ld8(y + 16)) | (ld8(x + 24) ^ ld8(y + 24))) return 1;
    x += 32; y += 32; n -= 32;
  }
  while (n >= 8) { if (ld8(x) != ld8(y)) return 1; x += 8; y += 8; n -= 8; }
  for (; n; n--, x++, y++) if (*x != *y) return 1;
  return 0;
}

static char buf[1 << 16];
static size_t blen;
static void out_flush(void) {
  if (log_fd == -2) {
    static const char def[] = "/tmp/kwspy.txt";
    log_fd = (int)sys6(56, -100, (long)def, 01 | 0100 | 01000 | 02000000, 0644, 0, 0); // openat O_WRONLY|O_CREAT|O_TRUNC|O_CLOEXEC
  }
  if (log_fd >= 0 && blen) sys6(64, log_fd, (long)buf, (long)blen, 0, 0, 0);
  blen = 0;
}
static void out_s(const char *s, size_t n) {
  if (blen + n + 1 > sizeof buf) out_flush();
  if (n > sizeof buf - 1) n = sizeof buf - 1;
  for (size_t i = 0; i < n; i++) buf[blen++] = s[i];
}
static void out_u(u64 v, int hex) {
  char t[24]; int i = 24;
  do { int d = (int)(v % (hex ? 16 : 10)); t[--i] = (char)(d < 10 ? '0' + d : 'a' + d - 10); v /= hex ? 16 : 10; } while (v);
  out_s(t + i, (size_t)(24 - i));
}
static int starts(const char *p, size_t n, const char *s) {
  size_t i = 0;
  for (; s[i]; i++) if (i >= n || p[i] != s[i]) return 0;
  return 1;
}
static u64 num_after(const char *p, size_t n, const char *key) { // first number after key
  size_t k = 0; while (key[k]) k++;
  for (size_t i = 0; i + k <= n; i++) {
    size_t j = 0; while (j < k && p[i + j] == key[j]) j++;
    if (j == k) { u64 v = 0; for (i += k; i < n && p[i] >= '0' && p[i] <= '9'; i++) v = v * 10 + (u64)(p[i] - '0'); return v; }
  }
  return ~0ull;
}

static void end_frame(void) {
  busy = 1;
  out_s("F ", 2); out_u(++frame, 0); out_s("\n", 1);
  for (int i = 0; i < NS; i++) if (scans[i].p) {
    out_s("S ", 2); out_u((u64)scans[i].p, 1); out_s(" ", 1); out_u(scans[i].n, 0); out_s(" ", 1); out_u(scans[i].calls, 0); out_s("\n", 1);
    scans[i].p = 0;
  }
  for (int i = 0; i < NW; i++) if (writes[i].msgs) {
    out_s("W ", 2); out_u(writes[i].id, 0); out_s(" ", 1); out_u(writes[i].bytes, 0); out_s(" ", 1); out_u(writes[i].msgs, 0); out_s("\n", 1);
    writes[i].msgs = writes[i].bytes = 0;
  }
  out_flush();
  busy = 0;
}

ssize_t sendmsg(int fd, const struct msghdr *m, int flags) {
  // the ICD's frame: iov[0] = 8-byte header, iov[1] = JSON, iov[2] = pad, iov[3] = binary
  if (m && m->iovlen >= 3 && m->iov[0].len == 8 && m->iov[1].len > 8) {
    const char *j = m->iov[1].base; size_t jl = m->iov[1].len;
    if (starts(j, jl, "{\"op\":\"writeBuffer\"")) {
      u64 id = num_after(j, jl, "\"buffer\":"), len = m->iovlen >= 4 ? m->iov[3].len : 0;
      for (int k = 0; k < NW; k++) {
        int i = (int)((id + (u64)k) % NW);
        if (writes[i].msgs && writes[i].id == id) { writes[i].bytes += len; writes[i].msgs++; break; }
        if (!writes[i].msgs) { writes[i].id = id; writes[i].bytes = len; writes[i].msgs = 1; break; }
      }
    } else if (starts(j, jl, "{\"op\":\"vkCreateBuffer\"")) {
      out_s("C ", 2); out_s(j, jl); out_s("\n", 1);
    } else if (starts(j, jl, "{\"op\":\"present\"")) {
      end_frame();
    }
  }
  // the real sendmsg (musl's, found with dlsym(RTLD_NEXT)): it also fixes the pads of msghdr and of each cmsghdr
  // for the kernel; a raw syscall here broke Wayland's descriptor passing (gzdoom spun at 99% with no frames)
  static ssize_t (*real)(int, const struct msghdr *, int);
  if (!real) real = (ssize_t (*)(int, const struct msghdr *, int))dlsym((void *)-1 /* musl RTLD_NEXT */, "sendmsg");
  return real(fd, m, flags);
}
