/* Permissions, owner and umask for WASI programs (item LOST-MODES). WASI has none: stat() gives a file no permission bits, and chmod()
 * fails. InkShell's host has both: its answer to a stat carries them in the 7 bytes that a WASI filestat leaves unused (putStat in
 * wasi-stats.js), so a stat costs nothing more; a change is a request on /dev/inksoc (wasi-spawn.js), made by the program's own Linux
 * process: Linux decides who may, and its error comes back here.
 * A program takes part when it is linked with $MODES (tools/wasm-tools/build.sh): the linker sends its calls to the __wrap_ ones.
 * On a page or a guest from before, the calls succeed and change nothing, as compat_chmod() always did. */
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <wasi/api.h>
#include <wasi/libc-find-relpath.h>
#include "ink_ask.h"

/* ---- stat ---- */

static unsigned char extra[7]; /* bytes 17-23 of the last filestat: 1 = the host fills them, 0, mode, uid, gid (16 bits each) */

__wasi_errno_t __real___wasi_fd_filestat_get(__wasi_fd_t, __wasi_filestat_t *);
__wasi_errno_t __wrap___wasi_fd_filestat_get(__wasi_fd_t f, __wasi_filestat_t *s)
{
  __wasi_errno_t e = __real___wasi_fd_filestat_get(f, s);
  if (!e) memcpy(extra, (const char *)s + 17, 7); else extra[0] = 0;
  return e;
}
__wasi_errno_t __real___wasi_path_filestat_get(__wasi_fd_t, __wasi_lookupflags_t, const char *, __wasi_filestat_t *);
__wasi_errno_t __wrap___wasi_path_filestat_get(__wasi_fd_t f, __wasi_lookupflags_t l, const char *p, __wasi_filestat_t *s)
{
  __wasi_errno_t e = __real___wasi_path_filestat_get(f, l, p, s);
  if (!e) memcpy(extra, (const char *)s + 17, 7); else extra[0] = 0;
  return e;
}
static int fill(int r, struct stat *s)
{
  if (r || extra[0] != 1) return r;
  s->st_mode |= extra[1] | extra[2] << 8;
  s->st_uid = extra[3] | extra[4] << 8;
  s->st_gid = extra[5] | extra[6] << 8;
  return 0;
}
int __real_fstat(int, struct stat *);
int __wrap_fstat(int f, struct stat *s) { return fill(__real_fstat(f, s), s); }
int __real___wasilibc_nocwd_fstatat(int, const char *restrict, struct stat *restrict, int);
int __wrap___wasilibc_nocwd_fstatat(int d, const char *restrict p, struct stat *restrict s, int fl) /* stat, lstat and fstatat end here */
{
  return fill(__real___wasilibc_nocwd_fstatat(d, p, s, fl), s);
}

/* ---- changes ---- */

/* python3 carries its library inside (wasi-vfs), and that numbers open files its own way: the page would be told the wrong one. The page's
 * number is then the one with the same file behind it: a change through it is the same change. It is never above f: the page gives the
 * lowest free number, wasi-vfs counts up and never uses one again, and python3 has no dup here. Other programs: f itself */
__attribute__((weak)) void __internal_wasi_vfs_pack_fs(void);
__attribute__((import_module("wasi_snapshot_preview1"), import_name("fd_filestat_get"))) int page_filestat(int, __wasi_filestat_t *);
static int page_fd(int f)
{
  __wasi_filestat_t a, b;
  if (!__internal_wasi_vfs_pack_fs || f < 3) return f;
  if (__wasi_fd_filestat_get(f, &a)) return -1;
  for (int n = 3; n <= f; n++)
    if (!page_filestat(n, &b) && b.ino == a.ino && b.dev == a.dev) return n;
  return -1;
}

/* sends {"op":NAME ARGS} for the open file f (p: NULL) or the path p on the folder f (AT_FDCWD: the program's).
 * 1 = this host cannot (then as before: done, nothing changed) */
static int ask_file(const char *op, const char *args, int f, const char *p)
{
  ink_buf q = {0}; char ans[256] = "", t[96]; char *rel = NULL, *space = NULL; const char *folder;
  if (p && (f == AT_FDCWD || p[0] == '/')) {
    size_t cap = strlen(p) + 4096;
    if (!(rel = space = malloc(cap))) { errno = ENOMEM; return -1; }
    f = __wasilibc_find_relpath(p, &folder, &rel, cap); /* moves rel to a part of itself or of p */
    if (f < 0) { free(space); return -1; }
  }
  snprintf(t, sizeof t, "{\"op\":\"%s\",\"fd\":%d%s", op, page_fd(f), args);
  ink_puts(&q, t);
  if (p) { ink_puts(&q, ",\"path\":"); ink_str(&q, rel ? rel : p); }
  ink_puts(&q, "}");
  int r = ink_ask(&q, ans, sizeof ans), e = errno;
  free(q.b); free(space);
  errno = e;
  return r < 0 && (e == ENOSYS || strstr(ans, "unknown op")) ? 1 : r;
}
static int must_exist(int f, const char *p, int fl) /* today's answer on an older host */
{
  struct stat s;
  return p ? fstatat(f, p, &s, fl) : fstat(f, &s);
}
static int set_mode(int f, const char *p, mode_t m)
{
  char a[32]; snprintf(a, sizeof a, ",\"mode\":%u", (unsigned)m & 07777);
  int r = ask_file("chmod", a, f, p);
  return r == 1 ? must_exist(f, p, 0) : r;
}
int __wrap_chmod(const char *p, mode_t m) { return set_mode(AT_FDCWD, p, m); }
int __wrap_fchmod(int f, mode_t m) { return set_mode(f, NULL, m); }
int __wrap_fchmodat(int d, const char *p, mode_t m, int fl)
{
  if (fl & AT_SYMLINK_NOFOLLOW) { errno = ENOTSUP; return -1; } /* as Linux: a link has no permissions of its own */
  return set_mode(d, p, m);
}
static int set_owner(int f, const char *p, uid_t u, gid_t g, int fl)
{
  char a[64]; snprintf(a, sizeof a, ",\"uid\":%d,\"gid\":%d%s", (int)u, (int)g, fl ? ",\"nofollow\":true" : "");
  int r = ask_file("chown", a, f, p);
  return r == 1 ? must_exist(f, p, fl) : r;
}
int __wrap_chown(const char *p, uid_t u, gid_t g) { return set_owner(AT_FDCWD, p, u, g, 0); }
int __wrap_lchown(const char *p, uid_t u, gid_t g) { return set_owner(AT_FDCWD, p, u, g, AT_SYMLINK_NOFOLLOW); }
int __wrap_fchown(int f, uid_t u, gid_t g) { return set_owner(f, NULL, u, g, 0); }
int __wrap_fchownat(int d, const char *p, uid_t u, gid_t g, int fl) { return set_owner(d, p, u, g, fl & AT_SYMLINK_NOFOLLOW); }

/* ---- who runs this ---- */

static int ask(const char *request, char *ans, size_t cap) /* 0: `ans` holds the answer; errno stays */
{
  ink_buf q = {0}; int e = errno;
  ink_puts(&q, request);
  int r = ink_ask(&q, ans, cap);
  free(q.b); errno = e;
  return r;
}
static long id(int group) /* root on an older host, whose files all look like root's */
{
  static int asked; static long u, g; char ans[256];
  if (!asked++ && !ask("{\"op\":\"ids\"}", ans, sizeof ans)) { u = ink_num(ans, "uid", 0); g = ink_num(ans, "gid", 0); }
  return group ? g : u;
}
uid_t __wrap_getuid(void) { return (uid_t)id(0); }
uid_t __wrap_geteuid(void) { return (uid_t)id(0); }
gid_t __wrap_getgid(void) { return (gid_t)id(1); }
gid_t __wrap_getegid(void) { return (gid_t)id(1); }
/* mask: the program's umask, once it was needed; sent: what the host has, not the same during and after a call that lent it */
static int mask = -1, sent = -1;
static mode_t send_mask(long m) /* m: the new one, -1: only read it. The answer is the one before */
{
  char a[48] = "{\"op\":\"umask\"}", ans[256];
  if (m >= 0) snprintf(a, sizeof a, "{\"op\":\"umask\",\"mask\":%ld}", m);
  mode_t old = (mode_t)(ask(a, ans, sizeof ans) ? 022 : ink_num(ans, "mask", 022));
  sent = m >= 0 ? (int)m : (int)old;
  return old;
}
mode_t __wrap_umask(mode_t m)
{
  mode_t old = send_mask(m & 0777);
  if (mask >= 0) old = (mode_t)mask;
  mask = m & 0777;
  return old;
}

/* ---- the mode of a new file or folder ----
 * WASI's open() and mkdir() have none: Linux makes a file with 0666 and a folder with 0777, less the umask. For another mode the umask
 * is set for that one call, so a private file is private from its first moment. It is given back only before the next thing that uses it
 * (every new file of the libc, fopen's too, ends in the two calls below; another program starts through ink_ask): 1,000 files of one mode
 * cost one request. */

static int next = -1; /* the mode that open() or mkdir() was called with, for the call below */
static char *use_mask(mode_t usual, const char **p) /* a request: *p becomes a copy (free it), the libc's one buffer for paths is used again */
{
  mode_t want = next < 0 ? usual : (mode_t)next & usual;
  if (mask < 0 ? want == usual : (want & ~mask) == (usual & ~sent)) return NULL;
  char *copy = strdup(*p);
  if (mask < 0) mask = send_mask(-1);
  if ((want & ~mask) != (usual & ~sent)) send_mask(want == usual ? mask : ((~want | mask) & 0777));
  if (copy) *p = copy;
  return copy;
}
int __real___wasilibc_nocwd_openat_nomode(int, const char *, int);
int __wrap___wasilibc_nocwd_openat_nomode(int d, const char *p, int fl)
{
  char *copy = fl & O_CREAT ? use_mask(0666, &p) : NULL;
  int f = __real___wasilibc_nocwd_openat_nomode(d, p, fl), e = errno;
  free(copy); errno = e;
  return f;
}
int __real___wasilibc_nocwd_mkdirat_nomode(int, const char *);
int __wrap___wasilibc_nocwd_mkdirat_nomode(int d, const char *p)
{
  char *copy = use_mask(0777, &p);
  int r = __real___wasilibc_nocwd_mkdirat_nomode(d, p), e = errno;
  free(copy); errno = e;
  return r;
}
int __real_ink_ask(ink_buf *, char *, size_t);
int __wrap_ink_ask(ink_buf *q, char *ans, size_t cap)
{
  if (sent != mask && mask >= 0 && q->b && strstr(q->b, "\"op\":\"spawn\"")) send_mask(mask);
  return __real_ink_ask(q, ans, cap);
}

int __real_open(const char *, int, ...);
int __real_openat(int, const char *, int, ...);
/* the libc's *at() calls end in open() and mkdir() for AT_FDCWD, which are the ones here */
static int real_open(int d, const char *p, int fl, int m)
{
  next = m;
  int f = d == AT_FDCWD ? __real_open(p, fl, 0) : __real_openat(d, p, fl, 0);
  next = -1;
  return f;
}
static int open_mode(int d, const char *p, int fl, mode_t m)
{
  if (!(fl & O_CREAT)) return real_open(d, p, fl, -1);
  if (!(m & 0111)) return real_open(d, p, fl, (int)m);
  /* only a chmod gives a file the right to run, and only a new file gets it */
  int f = real_open(d, p, fl | O_EXCL, (int)m);
  if (f >= 0) {
    int e = errno;
    if (mask < 0) mask = send_mask(-1);
    if (m & ~mask & 0111) __wrap_fchmod(f, m & ~mask & 0777);
    errno = e;
  } else if (errno == EEXIST && !(fl & O_EXCL)) f = real_open(d, p, fl, (int)m);
  return f;
}
int __wrap_open(const char *p, int fl, ...)
{
  mode_t m = 0;
  if (fl & O_CREAT) { va_list l; va_start(l, fl); m = va_arg(l, int); va_end(l); }
  return open_mode(AT_FDCWD, p, fl, m);
}
int __wrap_openat(int d, const char *p, int fl, ...)
{
  mode_t m = 0;
  if (fl & O_CREAT) { va_list l; va_start(l, fl); m = va_arg(l, int); va_end(l); }
  return open_mode(d, p, fl, m);
}
int __real_mkdir(const char *, mode_t);
int __wrap_mkdir(const char *p, mode_t m)
{
  next = (int)(m & 0777);
  int r = __real_mkdir(p, m);
  next = -1;
  return r;
}
int __real_mkdirat(int, const char *, mode_t);
int __wrap_mkdirat(int d, const char *p, mode_t m)
{
  if (d == AT_FDCWD) return __wrap_mkdir(p, m);
  next = (int)(m & 0777);
  int r = __real_mkdirat(d, p, m);
  next = -1;
  return r;
}
