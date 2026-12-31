/* inkwasi (item M3, InkShell, MIT): the guest half of InkShell's WebAssembly bridge on the unkernel kernel.
 *
 * binfmt_misc hands every "\0asm\1\0\0\0" file to this program (registered with flag P by
 * /usr/local/sbin/inksoc-uk-setup, in place of unkernel's kwwasi). It connects to the host over vsock
 * (CID 2, port 1031), sends argv, environment, its buffer and the module file's identity, sends the
 * module when the host asks for it, and then serves "remote Linux calls": the host (inkwasi.js, which
 * runs the program with InkShell's wasi.js) sends one call at a time with x86-64 numbers and argument
 * layouts (what wasi.js speaks), this process makes it as an aarch64 Linux call of its own and answers
 * with the result and the first OUTLEN bytes of its buffer. So the program's files, pipes, terminal,
 * sockets and children are this process's, in the guest: a child is a fork of this process that
 * connects again (CHILD frame) and is driven the same way (dup2, chdir, execve), as on InkShell's own kernel.
 *
 * Frames (little endian), both ways [u32 payload length][u32 type][payload]:
 *   guest -> host: 1 HELLO  u32 pid, u32 size, u64 base, u64 dev, ino, file size, mtime ns, ctime ns,
 *                          then "path\0argv0\0argv1...\0\0ENV=1\0..." and one more \0 for each empty argument, because an
 *                          empty argument looks like the end of the arguments (wasi.js parseInfo; one that does not know ignores them)
 *                  2 CHILD  u32 pid, u32 parent pid (a fork of a served process, before any call)
 *                  6 FIRST  i64 r, then the answer of nr 1002 (512 bytes + the folder): sent before HELLO (SHORT-GREP), so the
 *                           program's first call needs no round trip; a host that does not know it still asks 1002
 *                  3 DATA   module bytes (when asked), 4 END (no payload)
 *                  5 REPLY  i64 r, then OUTLEN bytes of the buffer
 *   host -> guest: 16 NEED  u32 (1 = send the module, 0 = the host has it)
 *                  17 CALL  u32 nr (x86-64), u32 outlen, u32 datalen, u32 0, i64 a[6], data (copied to the buffer first)
 * read/write (nr 0/1) on a pipe or FIFO never block (item M19): a full or empty pipe waits 20 ms at most, then answers
 * AGAIN (-1000, not an errno) and the host's Worker asks again, so no call holds the bridge while the other
 * side of the pipe waits for its own call (WASM|WASM pipes hung on WebKit).
 * nr 1000 (STAT-MANY-FIX, not a Linux number) = newfstatat of many names in one call: a[0] dirfd, a[1] where to put the answers
 * (inside the buffer), a[2] count N, a[3] flags; the buffer holds N NUL-terminated names; answer i (at a[1] + 152 * i) is
 * [i64 r (0 or -errno)][x86-64 struct stat, 144 bytes]; the result is N. A stub without it answers ENOSYS (-38: the host stops asking).
 * nr 1001 (SPAWN-FAST) = a whole spawn in one call, see spawn(). nr 1002 (HELLO-PREFETCH) = a program's first questions in one call.
 * nr 1003 (OPEN-READ) = openat + fstat + the whole of a small regular file in one call (see the case).
 * X86-BRIDGE-SIG: nr 1005-1007 (signals, see sigset()): once a host asked for them, a signal the stub catches is recorded
 * (with its siginfo) and the stub tells the host with frame 7 SIGNAL (guest -> host, no payload): sent before the next REPLY, or
 * at once while the stub waits for a call; a host that does not know it ignores it (inkwasi-link.js reads only type 5).
 * nr 231 (exit_group) ends this process; nr 59 (execve) answers only when it fails (the vsock socket is
 * close-on-exec: the host reads the close as success); nr 57 (fork) answers the child's pid.
 * Built freestanding (no libc): tools/inkwasi/build.sh. */
typedef unsigned long u64;
typedef long i64;
typedef unsigned int u32;
typedef int i32;
typedef unsigned short u16;
typedef short i16;
typedef unsigned char u8;

#define PORT 1031
#define BUFSZ (2u << 20)  /* the buffer the host writes data to / reads results from */
#define SIZE (1u << 20)   /* what the host is told (wasi.js chunk size); the rest is slack for path + stat */

static i64 sc(i64 n, i64 a, i64 b, i64 c, i64 d, i64 e, i64 f)
{
  register i64 x8 __asm__("x8") = n;
  register i64 x0 __asm__("x0") = a;
  register i64 x1 __asm__("x1") = b;
  register i64 x2 __asm__("x2") = c;
  register i64 x3 __asm__("x3") = d;
  register i64 x4 __asm__("x4") = e;
  register i64 x5 __asm__("x5") = f;
  __asm__ volatile("svc 0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3), "r"(x4), "r"(x5) : "memory");
  return x0;
}
#define S0(n) sc(n, 0, 0, 0, 0, 0, 0)
#define S1(n, a) sc(n, (i64)(a), 0, 0, 0, 0, 0)
#define S2(n, a, b) sc(n, (i64)(a), (i64)(b), 0, 0, 0, 0)
#define S3(n, a, b, c) sc(n, (i64)(a), (i64)(b), (i64)(c), 0, 0, 0)
#define S4(n, a, b, c, d) sc(n, (i64)(a), (i64)(b), (i64)(c), (i64)(d), 0, 0)
#define S5(n, a, b, c, d, e) sc(n, (i64)(a), (i64)(b), (i64)(c), (i64)(d), (i64)(e), 0)

enum { A_GETCWD = 17, A_DUP3 = 24, A_FCNTL = 25, A_IOCTL = 29, A_MKDIRAT = 34, A_UNLINKAT = 35, A_SYMLINKAT = 36,
  A_LINKAT = 37, A_FTRUNCATE = 46, A_CHDIR = 49, A_OPENAT = 56, A_CLOSE = 57, A_PIPE2 = 59, A_GETDENTS64 = 61,
  A_FCHMOD = 52, A_FCHMODAT = 53,
  A_FCHOWNAT = 54, A_FCHOWN = 55, A_UTIMENSAT = 88, A_UMASK = 166, A_GETEUID = 175, A_GETEGID = 177, A_LSEEK = 62, A_READ = 63, A_WRITE = 64, A_WRITEV = 66, A_PREAD = 67, A_PWRITE = 68, A_PPOLL = 73, A_READLINKAT = 78,
  A_FSTATAT = 79, A_FSTAT = 80, A_EXIT = 93, A_EXIT_GROUP = 94, A_NANOSLEEP = 101, A_KILL = 129, A_TKILL = 130, A_TGKILL = 131, A_SIGACTION = 134, A_SIGPROCMASK = 135, A_GETPID = 172,
  A_GETITIMER = 102, A_SETITIMER = 103,
  A_GETPPID = 173, A_SOCKET = 198, A_SOCKETPAIR = 199, A_BIND = 200, A_LISTEN = 201, A_CONNECT = 203,
  A_GETSOCKNAME = 204, A_GETPEERNAME = 205, A_SENDTO = 206, A_SETSOCKOPT = 208, A_GETSOCKOPT = 209, A_SHUTDOWN = 210,
  A_SENDMSG = 211, A_RECVMSG = 212, A_ACCEPT4 = 242, A_CLONE = 220, A_EXECVE = 221, A_MMAP = 222,
  A_WAIT4 = 260, A_RENAMEAT2 = 276, A_MEMFD_CREATE = 279, A_PREADV2 = 286, A_PWRITEV2 = 287 };

static void *mcpy(void *d, const void *s, u64 n) { u8 *a = d; const u8 *b = s; while (n--) *a++ = *b++; return d; }
static u64 slen(const char *s) { u64 n = 0; while (s[n]) n++; return n; }
static void say(const char *m) { S3(A_WRITE, 2, m, slen(m)); }
static __attribute__((noreturn)) void die(int code) { for (;;) S1(A_EXIT_GROUP, code); }

static int ch = -1;
static u8 *buf;

static int put(const void *p, u64 n)
{
  const u8 *b = p;
  while (n) { i64 w = S3(A_WRITE, ch, b, n); if (w == -4) continue; if (w <= 0) return -1; b += w; n -= (u64)w; }
  return 0;
}
static int frame(u32 type, const void *p, u32 n, const void *q, u32 m);
/* X86-BRIDGE-SIG: signals the host asked to see (sigset) land in sig_h, which records them; sig_tell sends frame 7 once per batch */
static volatile u64 sig_pend;    /* bit s - 1 = signal s recorded and not yet taken (nr 1006) */
static u8 sig_info[64][128];     /* its siginfo (the last one: standard signals do not queue, as on Linux) */
static int sig_on, sig_told, sig_pipe[2] = { -1, -1 }; /* self-pipe: a signal that comes just before a wait still wakes it */
static void sig_tell(void)
{
  if (sig_on && sig_pend && !sig_told) { sig_told = 1; frame(7, 0, 0, 0, 0); }
}
static int get(void *p, u64 n)
{
  u8 *b = p;
  while (n) {
    if (sig_on) { /* wait for the host or a signal, whichever comes first (the pipe has a byte for each signal) */
      struct { i32 fd; i16 ev, rev; } pf[2] = { { ch, 1, 0 }, { sig_pipe[0], 1, 0 } };
      i64 k = sc(A_PPOLL, (i64)pf, 2, 0, 0, 8, 0);
      if (pf[1].rev) { u8 junk[64]; while (S3(A_READ, sig_pipe[0], junk, sizeof junk) > 0) {} }
      sig_tell();
      if (k == -4 || !(pf[0].rev)) continue;
    }
    i64 r = S3(A_READ, ch, b, n); if (r == -4) continue; if (r <= 0) return -1; b += r; n -= (u64)r;
  }
  return 0;
}
/* X86-BRIDGE-COST (X86_BRIDGE=fast in this process's environment, off by default): a frame in one writev, so the host gets one
   vsock packet instead of up to three (header, result, data) and the guest makes one system call instead of three */
static int onepkt;
static int frame(u32 type, const void *p, u32 n, const void *q, u32 m)
{
  u32 h[2] = { n + m, type };
  if (!onepkt) return put(h, 8) || put(p, n) || (m && put(q, m)) ? -1 : 0;
  struct { const u8 *b; u64 n; } v[3] = { { (const u8 *)h, 8 }, { p, n }, { q, m } };
  int i = 0, k = m ? 3 : 2;
  while (i < k) {
    i64 w = S3(A_WRITEV, ch, v + i, k - i);
    if (w == -4) continue;
    if (w <= 0) return -1;
    while (i < k && (u64)w >= v[i].n) w -= (i64)v[i++].n;
    if (i < k) { v[i].b += w; v[i].n -= (u64)w; }
  }
  return 0;
}

static int connect_host(void)
{
  i64 s = S3(A_SOCKET, 40 /* AF_VSOCK */, 1 | 0x80000 /* SOCK_STREAM | SOCK_CLOEXEC */, 0);
  if (s < 0) return -1;
  struct { u16 family, r1; u32 port, cid; u8 flags, zero[3]; } a = { 40, 0, PORT, 2, 0, { 0, 0, 0 } };
  if (S3(A_CONNECT, s, &a, sizeof a) < 0) { S1(A_CLOSE, s); return -1; }
  ch = (int)s;
  return 0;
}

/* x86-64 open flags <-> aarch64 (O_DIRECTORY, O_NOFOLLOW, O_DIRECT, O_LARGEFILE differ; the rest is the same) */
static i64 oflags_in(i64 f)
{
  i64 o = f & ~(i64)(0x10000 | 0x20000 | 0x4000 | 0x8000);
  if (f & 0x10000) o |= 0x4000;
  if (f & 0x20000) o |= 0x8000;
  if (f & 0x4000) o |= 0x10000;
  if (f & 0x8000) o |= 0x20000;
  return o;
}
static i64 oflags_out(i64 f)
{
  if (f < 0) return f;
  i64 o = f & ~(i64)(0x4000 | 0x8000 | 0x10000 | 0x20000);
  if (f & 0x4000) o |= 0x10000;
  if (f & 0x8000) o |= 0x20000;
  if (f & 0x10000) o |= 0x4000;
  if (f & 0x20000) o |= 0x8000;
  return o;
}
/* aarch64 struct stat (128 bytes) -> x86-64 struct stat (144 bytes), in place; times are at the same offsets */
static void stat_out(u8 *p)
{
  u32 mode, nlink, uid, gid; u64 rdev; i32 blksize;
  mcpy(&mode, p + 16, 4); mcpy(&nlink, p + 20, 4); mcpy(&uid, p + 24, 4); mcpy(&gid, p + 28, 4);
  mcpy(&rdev, p + 32, 8); mcpy(&blksize, p + 56, 4);
  u64 nl = nlink, z = 0; i64 bs = blksize;
  mcpy(p + 16, &nl, 8); mcpy(p + 24, &mode, 4); mcpy(p + 28, &uid, 4); mcpy(p + 32, &gid, 4); mcpy(p + 36, &z, 4);
  mcpy(p + 40, &rdev, 8); mcpy(p + 56, &bs, 8);
  mcpy(p + 128, &z, 8); mcpy(p + 136, &z, 8);
}

/* item M19: read/write that never block on a pipe. A descriptor the program made non-blocking itself keeps its EAGAIN;
 * any other pipe/FIFO is read or written with RWF_NOWAIT (or, on a kernel without it for pipes, with O_NONBLOCK
 * set around the call) and "would block" waits in a poll of 20 ms at most, then becomes AGAIN, which the host's Worker asks again. */
#define AGAIN (-1000)
static int nowait = 1;
/* READ-FAST: a pipe this process reads or writes gets 1 MiB of room (F_SETPIPE_SZ; Linux default 64 KiB), so one bridge call
 * moves up to 1 MiB instead of 64 KiB (the writer fills the pipe while the reader's call is on its way). Best effort: a refusal
 * (EPERM over the user's pipe quota) keeps the old size. INK_PIPEBIG=0 in the program's environment turns it off (the test's "before"). */
static int bigpipe = 1;
#define PIPE_ROOM (1 << 20)
static i64 rw(int wr, i64 *a)
{
  i64 fd = a[0], fl = S2(A_FCNTL, fd, 3), r;
  u8 st[128]; u32 mode = 0;
  if (fl < 0 || (fl & 04000) || S2(A_FSTAT, fd, st) < 0 || (mcpy(&mode, st + 16, 4), (mode & 0170000) != 0010000))
    return S3(wr ? A_WRITE : A_READ, fd, a[1], a[2]);
  if (bigpipe && S2(A_FCNTL, fd, 1032 /* F_GETPIPE_SZ */) < PIPE_ROOM) S3(A_FCNTL, fd, 1031 /* F_SETPIPE_SZ */, PIPE_ROOM);
  struct { i64 base, len; } iov = { a[1], a[2] };
  for (int k = 0;; k++) {
    if (nowait) {
      r = sc(wr ? A_PWRITEV2 : A_PREADV2, fd, (i64)&iov, 1, -1, -1, 8 /* RWF_NOWAIT */);
      if (r == -95 || r == -22) { nowait = 0; continue; } /* EOPNOTSUPP / EINVAL: no RWF_NOWAIT on pipes here */
    } else {
      S3(A_FCNTL, fd, 4, fl | 04000);
      r = S3(wr ? A_WRITE : A_READ, fd, a[1], a[2]);
      S3(A_FCNTL, fd, 4, fl);
    }
    if (r != -11) return r;
    if (k) return AGAIN;
    /* would block: wait here a little (20 ms at most), once, before the host has to ask again */
    struct { i32 fd; i16 ev, rev; } pf = { (i32)fd, wr ? 4 : 1, 0 };
    struct { i64 s, ns; } ts = { 0, 20000000 };
    sc(A_PPOLL, (i64)&pf, 1, (i64)&ts, 0, 8, 0);
  }
}

/* X86-BRIDGE-UNIX: a socket call that may wait (accept4, sendmsg, recvmsg). w = 0 (every host that does not know this): the call
 * blocks here, as the program asked. w > 0 (an x86 program with green threads, which must not all stop while one waits): on a
 * descriptor the program did not make non-blocking itself, wait w - 1 ms at most and answer AGAIN if it still would block; the
 * host parks that thread and asks again later. msghdr, iovec, cmsghdr and the socket addresses have the same layout on x86-64
 * and aarch64, so the host builds them in the buffer and they go to the kernel as they are. */
static i64 sockwait(u32 nr, i64 *a, i64 w)
{
  i64 fd = a[0], fl = S2(A_FCNTL, fd, 3);
  int acc = nr == 288, out = nr == 46;
  if (!w || fl < 0 || (fl & 04000) || (!acc && (a[2] & 0x40 /* MSG_DONTWAIT */)))
    return acc ? S4(A_ACCEPT4, fd, a[1], a[2], a[3]) : S3(out ? A_SENDMSG : A_RECVMSG, fd, a[1], a[2]);
  for (int k = 0;; k++) {
    i64 r;
    if (acc) {
      struct { i32 fd; i16 ev, rev; } pf = { (i32)fd, 1, 0 };
      struct { i64 s, ns; } ts = { 0, 0 };
      r = sc(A_PPOLL, (i64)&pf, 1, (i64)&ts, 0, 8, 0);
      r = r > 0 ? S4(A_ACCEPT4, fd, a[1], a[2], a[3]) : r < 0 ? r : -11;
    } else r = S3(out ? A_SENDMSG : A_RECVMSG, fd, a[1], a[2] | 0x40);
    if (r != -11) return r;
    if (k || w <= 1) return AGAIN;
    struct { i32 fd; i16 ev, rev; } pf = { (i32)fd, out ? 4 : 1, 0 };
    struct { i64 s, ns; } ts = { (w - 1) / 1000, ((w - 1) % 1000) * 1000000 };
    sc(A_PPOLL, (i64)&pf, 1, (i64)&ts, 0, 8, 0);
  }
}

/* X86-BRIDGE-SIG: the program's signals are this process's (the kernel routes them, as kill, tgkill, a child's exit, a timer or
 * Ctrl-C send them). The host keeps the program's handlers and masks; here a signal it wants is caught (sig_h records it and
 * wakes get()), one it ignores is ignored, and the rest keep the kernel's default (terminate, with the status the parent's wait4
 * sees). Caught signals interrupt this process's waiting call (no SA_RESTART: EINTR), and the host decides, as Linux does from
 * the program's SA_RESTART, whether to make it again. */
static u8 sig_mode[65]; /* 0 default, 1 ignore, 2 caught */
static void sig_h(int s, u8 *si, void *uc)
{
  (void)uc;
  if (s >= 1 && s <= 64) { mcpy(sig_info[s - 1], si, 128); sig_pend |= 1ul << (s - 1); }
  u8 c = 0;
  S3(A_WRITE, sig_pipe[1], &c, 1);
}
__attribute__((naked, used)) static void sig_ret(void) { __asm__ volatile("mov x8, #139\n\tsvc 0"); } /* rt_sigreturn */
struct ksa { u64 h, fl, r, mask; };
/* nr 1005 SIG-SET: at a[0] (the buffer) u64 signals to catch, u64 signals to ignore (bit s - 1), the rest default (64-bit masks
 * do not fit the call's numbers, which the host carries as doubles). a[2] = 1: only start
 * (the self-pipe, this process's mask cleared) and answer at a[3]: u64 signals ignored now (inherited, e.g. `nohup`, `&`),
 * u64 the mask this process had. */
static i64 sigset(i64 *a)
{
  if (!sig_on) {
    i64 r = S2(A_PIPE2, sig_pipe, 0x80000 | 0x800); /* O_CLOEXEC | O_NONBLOCK */
    if (r < 0) return r;
    sig_on = 1;
    u64 ign = 0, old = 0, none = 0;
    for (int s = 1; s <= 64; s++) {
      struct ksa o = { 0, 0, 0, 0 };
      if (s != 9 && s != 19 && S4(A_SIGACTION, s, 0, &o, 8) == 0 && o.h == 1) { sig_mode[s] = 1; ign |= 1ul << (s - 1); }
    }
    S4(A_SIGPROCMASK, 2 /* SIG_SETMASK */, &none, &old, 8);
    if (a[2] == 1 && a[3]) { mcpy((u8 *)a[3], &ign, 8); mcpy((u8 *)a[3] + 8, &old, 8); }
  }
  if (a[2] == 1) return 0;
  u64 cat, ign;
  mcpy(&cat, (u8 *)a[0], 8); mcpy(&ign, (u8 *)a[0] + 8, 8);
  for (int s = 1; s <= 64; s++) {
    u64 bit = 1ul << (s - 1);
    int want = (cat & bit) ? 2 : (ign & bit) ? 1 : 0;
    if (s == 9 || s == 19 || want == sig_mode[s]) continue;
    struct ksa n = { want == 2 ? (u64)sig_h : (u64)want, want == 2 ? 4 | 0x04000000 : 0, want == 2 ? (u64)sig_ret : 0, ~0ul };
    if (S4(A_SIGACTION, s, &n, 0, 8) == 0) sig_mode[s] = (u8)want;
  }
  return 0;
}
/* nr 1006 SIG-TAKE: the recorded signals, lowest first, as [siginfo 128] each at a[0], a[1] at most; the answer is how many */
static i64 sigtake(i64 *a)
{
  u64 all = ~0ul, old = 0;
  S4(A_SIGPROCMASK, 2, &all, &old, 8);
  i64 n = 0;
  for (int s = 1; s <= 64 && n < a[1]; s++)
    if (sig_pend & (1ul << (s - 1))) { mcpy((u8 *)a[0] + 128 * n++, sig_info[s - 1], 128); sig_pend &= ~(1ul << (s - 1)); }
  sig_told = 0;
  S4(A_SIGPROCMASK, 2, &old, 0, 8);
  return n;
}
/* nr 1007 SIG-DIE: end as the kernel ends a process for signal a[0] (the program's default action, when the signal was raised
 * inside the program or was held while blocked): default disposition, unblocked, sent to itself. 0 when it lives on (stop). */
static i64 sigdie(i64 *a)
{
  i64 s = a[0];
  if (s < 1 || s > 64) return -22;
  struct ksa n = { 0, 0, 0, 0 };
  u64 bit = 1ul << (s - 1);
  S4(A_SIGACTION, s, &n, 0, 8);
  sig_mode[s] = 0;
  S4(A_SIGPROCMASK, 1 /* SIG_UNBLOCK */, &bit, 0, 8);
  S2(A_KILL, S0(A_GETPID), s);
  return 0;
}

/* SPAWN-VFORK: the child shares this process's memory (CLONE_VM | CLONE_VFORK, as posix_spawn): no copy of the page tables, no
 * copy-on-write faults afterwards, and no error pipe; the parent sleeps until the child's execve worked or it exited, then reads
 * the child's error from sp_err. The child runs sp_child on a stack of its own (it must not touch this function's frame). */
static i32 sp_fd[3]; static char *sp_cwd, **sp_paths, **sp_argv, **sp_envp; static i64 sp_np; static volatile i64 sp_err;
static u8 sp_stack[16384] __attribute__((aligned(16)));
static __attribute__((noreturn, used)) void sp_child(void)
{
  i64 err = 0, r;
  for (int i = 0; i < 3 && !err; i++) if (sp_fd[i] >= 0 && sp_fd[i] != i) { r = S3(A_DUP3, sp_fd[i], i, 0); if (r < 0) err = r; }
  if (!err && sp_cwd[0]) { r = S1(A_CHDIR, sp_cwd); if (r < 0) err = r; }
  if (!err) {
    err = -2;
    for (i64 i = 0; i < sp_np; i++) {
      r = S3(A_EXECVE, sp_paths[i], sp_argv, sp_envp);
      if (err == -2 || r != -2) err = r;
      if (r != -2 && r != -13 && r != -20) break;
    }
  }
  sp_err = err;
  for (;;) S1(A_EXIT, 127);
}
static i64 vclone(void)
{
  register i64 x8 __asm__("x8") = A_CLONE;
  register i64 x0 __asm__("x0") = 0x4000 | 0x100 | 17; /* CLONE_VFORK | CLONE_VM | SIGCHLD */
  register i64 x1 __asm__("x1") = (i64)(sp_stack + sizeof sp_stack);
  register i64 x2 __asm__("x2") = 0, x3 __asm__("x3") = 0, x4 __asm__("x4") = 0;
  __asm__ volatile("svc 0\n\tcbnz x0, 1f\n\tbl sp_child\n1:" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3), "r"(x4) : "memory", "x30");
  return x0;
}

/* SPAWN-FAST: nr 1001 (not a Linux number) = fork + dup2 + chdir + execve over the PATH list, done here in one call instead of
 * one bridge call each (dash's spawn paid ~10-15 ms per program on the iPhone). a[0] = number of paths, a[1] argc, a[2] envc; the
 * buffer holds i32 fd[3] (what the child's 0, 1, 2 become; -1 = keep), then NUL-terminated strings: cwd ("" = keep), the paths,
 * argv, env. The answer is the child's pid, or -errno (the child already reaped). Errors as the host's loop had them:
 * ENOENT/EACCES/ENOTDIR try the next path. */
static i64 spawn(i64 *a)
{
  i64 np = a[0], na = a[1], ne = a[2];
  if (np < 1 || na < 1 || ne < 0 || np + na + ne + 3 > (i64)((BUFSZ - SIZE) / 8)) return -22;
  mcpy(sp_fd, buf, 12);
  char **v = (char **)(buf + SIZE), *p = (char *)buf + 12;
  sp_cwd = p;
  p += slen(p) + 1;
  for (i64 i = 0; i < np + na + ne; i++) { char **slot = v + i + (i >= np) + (i >= np + na); *slot = p; p += slen(p) + 1; if ((u8 *)p > buf + SIZE) return -22; }
  sp_paths = v; sp_argv = v + np + 1; sp_envp = v + np + na + 2; sp_np = np;
  sp_argv[na] = 0; sp_envp[ne] = 0; sp_err = 0;
  i64 kid = vclone();
  if (kid < 0) return kid;
  if (sp_err < 0) { i32 st; i64 n; do n = S4(A_WAIT4, kid, &st, 0, 0); while (n == -4); return sp_err; }
  return kid;
}

/* one call, x86-64 number and layout */
static i64 call(u32 nr, i64 *a)
{
  i64 r;
  switch (nr) {
  case 0: return rw(0, a);
  case 1: return rw(1, a);
  case 3: return S1(A_CLOSE, a[0]);
  case 5: r = S2(A_FSTAT, a[0], a[1]); if (r == 0) stat_out((u8 *)a[1]); return r;
  case 7: { /* poll(fds, n, ms) */
    struct { i64 s, ns; } ts = { a[2] / 1000, (a[2] % 1000) * 1000000 };
    return sc(A_PPOLL, a[0], a[1], a[2] < 0 ? 0 : (i64)&ts, 0, 8, 0);
  }
  case 8: return S3(A_LSEEK, a[0], a[1], a[2]);
  case 16: return S3(A_IOCTL, a[0], a[1], a[2]);
  case 17: return S4(A_PREAD, a[0], a[1], a[2], a[3]);
  case 18: return S4(A_PWRITE, a[0], a[1], a[2], a[3]);
  case 33: if (a[0] == a[1]) { r = S2(A_FCNTL, a[0], 1); return r < 0 ? r : a[1]; } return S3(A_DUP3, a[0], a[1], 0);
  case 35: return S2(A_NANOSLEEP, a[0], a[1]); /* a[1]: the remainder (X86-BRIDGE-SIG: EINTR) */
  case 41: return S3(A_SOCKET, a[0], a[1], a[2]);
  case 42: return S3(A_CONNECT, a[0], a[1], a[2]);
  case 44: return sc(A_SENDTO, a[0], a[1], a[2], a[3], a[4], a[5]);
  /* X86-BRIDGE-UNIX: the rest of the socket calls, for x86 programs (x86jit/remote.mjs); same layouts on both */
  case 46: case 47: case 288: return sockwait(nr, a, a[5]);
  case 48: return S2(A_SHUTDOWN, a[0], a[1]);
  case 49: return S3(A_BIND, a[0], a[1], a[2]);
  case 50: return S2(A_LISTEN, a[0], a[1]);
  case 51: return S3(A_GETSOCKNAME, a[0], a[1], a[2]);
  case 52: return S3(A_GETPEERNAME, a[0], a[1], a[2]);
  case 53: return S4(A_SOCKETPAIR, a[0], a[1], a[2], a[3]);
  case 54: return S5(A_SETSOCKOPT, a[0], a[1], a[2], a[3], a[4]);
  case 55: return S5(A_GETSOCKOPT, a[0], a[1], a[2], a[3], a[4]);
  case 59: return S3(A_EXECVE, a[0], a[1], a[2]);
  case 61: return S4(A_WAIT4, a[0], a[1], a[2], a[3]);
  case 62: return S2(A_KILL, a[0], a[1]);
  case 110: return S0(A_GETPPID);
  case 200: return S2(A_TKILL, a[0], a[1]);
  case 234: return S3(A_TGKILL, a[0], a[1], a[2]);
  case 36: return S2(A_GETITIMER, a[0], a[1]);
  case 37: { /* alarm(s) = setitimer(ITIMER_REAL), the seconds left rounded as Linux does */
    struct { i64 is, iu, vs, vu; } n = { 0, 0, a[0], 0 }, o = { 0, 0, 0, 0 };
    r = S3(A_SETITIMER, 0, &n, &o);
    return r < 0 ? r : o.vs + (o.vu >= 500000 || (!o.vs && o.vu));
  }
  case 38: return S3(A_SETITIMER, a[0], a[1], a[2]);
  case 1005: return sigset(a);
  case 1006: return sigtake(a);
  case 1007: return sigdie(a);
  case 72: /* fcntl: F_GETFL's answer and F_SETFL's argument carry open flags */
    if (a[1] == 3) return oflags_out(S2(A_FCNTL, a[0], 3));
    if (a[1] == 4) return S3(A_FCNTL, a[0], 4, oflags_in(a[2]));
    return S3(A_FCNTL, a[0], a[1], a[2]);
  case 77: return S2(A_FTRUNCATE, a[0], a[1]);
  case 79: return S2(A_GETCWD, a[0], a[1]);
  case 80: return S1(A_CHDIR, a[0]);
  case 91: return S2(A_FCHMOD, a[0], a[1]); /* LOST-MODES: this process has the program's user, so Linux decides who may */
  case 93: return S3(A_FCHOWN, a[0], a[1], a[2]);
  case 95: return S1(A_UMASK, a[0]);
  case 107: return S0(A_GETEUID);
  case 108: return S0(A_GETEGID);
  case 217: return S3(A_GETDENTS64, a[0], a[1], a[2]);
  case 257: return S4(A_OPENAT, a[0], a[1], oflags_in(a[2]), a[3]);
  case 258: return S3(A_MKDIRAT, a[0], a[1], a[2]);
  case 1000: {
    const u8 *nm = buf; u8 *o = (u8 *)a[1];
    for (i64 i = 0; i < a[2]; i++, o += 152) {
      i64 e = S4(A_FSTATAT, a[0], nm, o + 8, a[3]);
      if (e == 0) stat_out(o + 8);
      mcpy(o, &e, 8);
      nm += slen((const char *)nm) + 1;
    }
    return a[2];
  }
  case 1001: return spawn(a);
  case 1004: { /* CLOSE-LAZY: close a[0] fds (i32 each, in the buffer) in one call: read-only files the host closed late */
    const i32 *f = (const i32 *)buf;
    for (i64 i = 0; i < a[0]; i++) S1(A_CLOSE, f[i]);
    return 0;
  }
  case 1003: { /* OPEN-READ: openat(a[0], a[1], a[2] x86 flags, a[3]) and, when it opened, at a[4]: i64 fstat r, x86 struct stat (144),
                  i64 n; then up to a[5] bytes of the file from offset 0 (only a regular file of 1..a[5] bytes; n = -1 when not read).
                  r = the fd or -errno. The file offset is left at n (the host serves those bytes, then reads on). */
    r = S4(A_OPENAT, a[0], a[1], oflags_in(a[2]), a[3]);
    if (r < 0) return r;
    u8 *o = (u8 *)a[4]; i64 v = S2(A_FSTAT, r, o + 8), n = -1;
    if (v == 0) stat_out(o + 8);
    mcpy(o, &v, 8);
    if (v == 0 && a[5] > 0) {
      u32 mode; i64 size; mcpy(&mode, o + 8 + 24, 4); mcpy(&size, o + 8 + 48, 8);
      if ((mode & 0170000) == 0100000 && size > 0 && size <= a[5]) {
        u8 *d = o + 160; n = 0;
        while (n < a[5]) { i64 k = S3(A_READ, r, d + n, a[5] - n); if (k == -4) continue; if (k <= 0) break; n += k; }
      }
    }
    mcpy(o + 152, &n, 8);
    return r;
  }
  case 1002: { /* HELLO-PREFETCH: at a[0] (in the buffer): i64 fd of "/" (O_DIRECTORY, close-on-exec); for fd 0, 1, 2: i64 fstat r,
                  x86 struct stat (144), i64 F_GETFL (x86 flags), i64 1 = a terminal (TCGETS works); at a[0] + 512 the folder; r = getcwd's */
    u8 *o = (u8 *)a[0];
    i64 v = S4(A_OPENAT, -100, "/", 0x4000 | 0x80000, 0);
    mcpy(o, &v, 8);
    for (int i = 0; i < 3; i++) {
      u8 *b = o + 8 + 168 * i;
      v = S2(A_FSTAT, i, b + 8); if (v == 0) stat_out(b + 8);
      mcpy(b, &v, 8);
      v = oflags_out(S2(A_FCNTL, i, 3)); mcpy(b + 152, &v, 8);
      u8 t[64]; v = S3(A_IOCTL, i, 0x5401, t) == 0; mcpy(b + 160, &v, 8);
    }
    return S2(A_GETCWD, o + 512, 4096);
  }
  case 260: return S5(A_FCHOWNAT, a[0], a[1], a[2], a[3], a[4]);
  case 262: r = S4(A_FSTATAT, a[0], a[1], a[2], a[3]); if (r == 0) stat_out((u8 *)a[2]); return r;
  case 263: return S3(A_UNLINKAT, a[0], a[1], a[2]);
  case 264: return S5(A_RENAMEAT2, a[0], a[1], a[2], a[3], 0);
  case 265: return S5(A_LINKAT, a[0], a[1], a[2], a[3], a[4]);
  case 266: return S3(A_SYMLINKAT, a[0], a[1], a[2]);
  case 267: return S4(A_READLINKAT, a[0], a[1], a[2], a[3]);
  case 268: return S3(A_FCHMODAT, a[0], a[1], a[2]);
  case 280: return S4(A_UTIMENSAT, a[0], a[1], a[2], a[3]);
  case 293: return S2(A_PIPE2, a[0], a[1]);
  /* X86-BRIDGE-SHM: memfd_create(name, flags) for x86 programs in Wine mode (x86jit/os/shm.mjs maps it shared) */
  case 319: return S2(A_MEMFD_CREATE, a[0], a[1]);
  default: return -38; /* ENOSYS */
  }
}

static __attribute__((noreturn)) void serve(void)
{
  for (;;) {
    struct { u32 h[2]; struct { u32 nr, outlen, datalen, pad; i64 a[6]; } c; } f;
    u32 *h = f.h;
    /* X86-BRIDGE-COST (onepkt): the header and the call in one read; a CALL frame is never shorter than the call */
    if (onepkt ? get(&f, sizeof f) || h[1] != 17 || h[0] < sizeof f.c
               : get(h, 8) || h[1] != 17 || h[0] < sizeof f.c || get(&f.c, sizeof f.c)) die(126);
#define c f.c
    if (c.datalen != h[0] - sizeof c || c.datalen > BUFSZ || c.outlen > BUFSZ) die(126);
    if (get(buf, c.datalen)) die(126);
    i64 r;
    if (c.nr == 231) die((int)c.a[0]);
    if (c.nr == 57) { /* fork: the child connects again and is served on its own connection */
      r = sc(A_CLONE, 17 /* SIGCHLD */, 0, 0, 0, 0, 0);
      if (r == 0) {
        S1(A_CLOSE, ch); ch = -1;
        if (sig_on) { /* its own self-pipe; no signal is pending in a new process */
          S1(A_CLOSE, sig_pipe[0]); S1(A_CLOSE, sig_pipe[1]);
          sig_pend = 0; sig_told = 0;
          if (S2(A_PIPE2, sig_pipe, 0x80000 | 0x800) < 0) die(126);
        }
        if (connect_host()) die(126);
        u32 k[2] = { (u32)S0(A_GETPID), (u32)S0(A_GETPPID) };
        if (frame(2, k, 8, 0, 0)) die(126);
        continue;
      }
    } else r = call(c.nr, c.a);
    sig_tell(); /* X86-BRIDGE-SIG: a signal that came during the call is known to the host before the answer */
    if (frame(5, &r, 8, buf, c.outlen)) die(126);
#undef c
  }
}

/* X86RUN-EXEC: /usr/local/bin/x86run is a link to this program, so the pid a shell sees for `x86run PROG` is the one that serves
 * the x86 program and a signal sent to it (timeout, kill $!) reaches that program, as after a real exec on Linux. Until then
 * x86run was a shell script whose last `exec` the WebAssembly sh runs as spawn + wait: the signal ended only the script.
 * Same steps as that script: usage, PROG found through $PATH when it has no slash (first regular file, as dash's command -v;
 * the shell's builtins are not looked at), "not found" / "no such file" with status 127, the program's real path (as the
 * kernel gives /proc/self/exe, D547 X86-RELPATH) as the file and argv[0] as typed. Returns the path; 0 = no PROG to run. */
static const char x86_usage[] = "usage: x86run PROG [ARGS...]   (static x86-64 ELF, run on x86jit instead of qemu-x86_64)\n";
static int isreg(const char *p)
{
  u8 st[128]; u32 mode;
  if (S4(A_FSTATAT, -100, p, st, 0) < 0) return 0;
  mcpy(&mode, st + 16, 4);
  return (mode & 0170000) == 0100000;
}
static void say3(const char *a, const char *b, const char *c) { say(a); say(b); say(c); }
static const char *x86run_path(int argc, char **argv, char **envp)
{
  static char found[4096 + 256], real[4096];
  if (argc < 2 || !argv[1][0]) { say(x86_usage); die(2); }
  const char *n = argv[1], *p = n;
  if ((n[0] == '-' && n[1] == 'h' && !n[2]) || (n[0] == '-' && n[1] == '-' && n[2] == 'h' && n[3] == 'e' && n[4] == 'l' && n[5] == 'p' && !n[6])) {
    S3(A_WRITE, 1, x86_usage, sizeof x86_usage - 1); die(0);
  }
  int slash = 0; for (const char *q = n; *q; q++) if (*q == '/') slash = 1;
  if (!slash) {
    const char *path = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"; /* dash's when PATH is unset */
    for (char **e = envp; *e; e++) if ((*e)[0] == 'P' && (*e)[1] == 'A' && (*e)[2] == 'T' && (*e)[3] == 'H' && (*e)[4] == '=') { path = *e + 5; break; }
    p = 0;
    for (const char *d = path;;) {
      const char *end = d; while (*end && *end != ':') end++;
      u64 dl = (u64)(end - d), nl = slen(n);
      if (dl + nl + 2 <= sizeof found) {
        mcpy(found, d, dl); u64 k = dl;
        if (dl) found[k++] = '/'; /* an empty entry is the current folder, as in dash */
        mcpy(found + k, n, nl + 1);
        if (isreg(found)) { p = found; break; }
      }
      if (!*end) break;
      d = end + 1;
    }
    if (!p) { say3("x86run: ", n, ": not found\n"); die(127); }
  }
  if (!isreg(p)) { say3("x86run: ", n, ": no such file\n"); die(127); }
  /* the real path: the kernel's name of the opened file (realpath(3) without libc) */
  i64 fd = S4(A_OPENAT, -100, p, 0x200000 | 0x80000 /* O_PATH | O_CLOEXEC */, 0), r = -1;
  if (fd >= 0) {
    char lk[32] = "/proc/self/fd/"; int i = 14; char dg[12]; int nd = 0; i64 v = fd;
    do dg[nd++] = (char)('0' + v % 10); while ((v /= 10));
    while (nd) lk[i++] = dg[--nd];
    lk[i] = 0;
    r = S4(A_READLINKAT, -100, lk, real, sizeof real - 1);
    S1(A_CLOSE, fd);
  }
  if (r <= 0 || real[0] != '/') { say3("x86run: ", n, ": cannot get its real path\n"); die(127); }
  real[r] = 0;
  return real;
}

__attribute__((used)) void cmain(i64 *sp)
{
  int argc = (int)sp[0];
  char **argv = (char **)(sp + 1), **envp = argv + argc + 1;
  const char *file, *a0, *base = argv[0];
  for (const char *q = argv[0]; *q; q++) if (*q == '/') base = q + 1;
  int first; /* argv index of the program's argv[1] */
  if (base[0] == 'x' && base[1] == '8' && base[2] == '6' && base[3] == 'r' && base[4] == 'u' && base[5] == 'n' && !base[6]) {
    file = x86run_path(argc, argv, envp); a0 = argv[1]; first = 2;
  } else {
    /* flag P: [this, file, the caller's argv[0], argv[1]...] */
    if (argc < 3) { say("inkwasi: run by binfmt_misc (flag P) only\n"); die(126); }
    file = argv[1]; a0 = argv[2]; first = 3;
  }
  int slash = 0; for (const char *p = a0; *p; p++) if (*p == '/') slash = 1;
  if (!slash) a0 = file; /* found through $PATH: the path exec ran (a link's own name), as kwwasi does */
  i64 fd = S4(A_OPENAT, -100, file, 0x80000, 0);
  if (fd < 0) { say("inkwasi: cannot open the program file\n"); die(126); }
  i64 m = sc(A_MMAP, 0, BUFSZ + 4096, 3, 0x22, -1, 0);
  if (m < 0 && m > -4096) die(126);
  buf = (u8 *)m;
  u8 st[144];
  if (S2(A_FSTAT, fd, st) < 0) die(126);
  /* item HOST-WAIT: right after a page reload the shell can run a program before the page's serveInkWasi listens (dev-check:
     sha256sum at uptime 3 s failed with this message); wait for it up to 60 s (600 x 100 ms; measured [CI-Chromium] local: the host answered at uptime ~19 s) instead of failing at once */
  for (int t = 0; connect_host(); t++) {
    if (t >= 600) { say("inkwasi: no WebAssembly host on vsock port 1031 (start the page's or test's serveInkWasi)\n"); die(126); }
    i64 ts[2] = { 0, 100000000 };
    S2(A_NANOSLEEP, ts, 0);
  }
  /* SHORT-GREP: the answer of HELLO-PREFETCH (1002) goes with the start, one bridge round trip less per program (~0.35 ms in
     CI WebKit of a ~10 ms short program) */
  {
    static u8 pre[512 + 4096];
    i64 pa[6] = { (i64)pre, 0, 0, 0, 0, 0 }, pr = call(1002, pa);
    if (frame(6, &pr, 8, pre, 512 + (pr > 0 ? (u32)pr : 0))) die(126);
  }
  /* HELLO: header, then the info strings, built in the buffer */
  struct { u32 pid, size; u64 base, dev, ino, fsize, mt, ct; } hi;
  u64 t;
  hi.pid = (u32)S0(A_GETPID); hi.size = SIZE; hi.base = (u64)buf;
  mcpy(&hi.dev, st, 8); mcpy(&hi.ino, st + 8, 8); mcpy(&hi.fsize, st + 48, 8);
  mcpy(&t, st + 88, 8); hi.mt = t * 1000000000u; mcpy(&t, st + 96, 8); hi.mt += t;
  mcpy(&t, st + 104, 8); hi.ct = t * 1000000000u; mcpy(&t, st + 112, 8); hi.ct += t;
  u64 n = 0;
#define ADD(s) do { u64 l_ = slen(s) + 1; if (n + l_ + 1 > BUFSZ) { say("inkwasi: arguments too long\n"); die(126); } mcpy(buf + n, s, l_); n += l_; } while (0)
  ADD(file); ADD(a0);
  u64 empty = 0;
  for (int i = first; i < argc; i++) { ADD(argv[i]); if (!argv[i][0]) empty++; }
  buf[n++] = 0;
  for (char **e = envp; *e; e++) {
    if (!**e) continue; /* not a variable; it would look like an empty argument's \0 at the end */
    ADD(*e);
    const char *v = *e, *k = "INK_PIPEBIG=0"; int j = 0;
    while (k[j] && v[j] == k[j]) j++;
    if (!k[j] && !v[j]) bigpipe = 0;
    const char *x = "X86_BRIDGE=fast"; j = 0;
    while (x[j] && v[j] == x[j]) j++;
    if (!x[j] && (!v[j] || v[j] == ':')) onepkt = 1;
  }
  if (n + empty > BUFSZ) { say("inkwasi: arguments too long\n"); die(126); }
  while (empty--) buf[n++] = 0;
  if (frame(1, &hi, sizeof hi, buf, (u32)n)) die(126);
  u32 h[2], need;
  if (get(h, 8) || h[1] != 16 || h[0] != 4 || get(&need, 4)) die(126);
  if (need) {
    for (;;) {
      i64 r = S3(A_READ, fd, buf, 256 << 10);
      if (r == -4) continue;
      if (r < 0) die(126);
      if (r == 0) break;
      if (frame(3, buf, (u32)r, 0, 0)) die(126);
    }
    if (frame(4, 0, 0, 0, 0)) die(126);
  }
  S1(A_CLOSE, fd);
  serve();
}

__attribute__((naked, noreturn)) void _start(void)
{
  __asm__ volatile("mov x0, sp\n\tbl cmain\n\tmov x0, #126\n\tmov x8, #94\n\tsvc 0");
}
