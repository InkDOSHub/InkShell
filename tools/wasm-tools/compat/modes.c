/* Permissions, owner and umask for WASI programs (item LOST-MODES). WASI has none: stat() gives a file no permission bits, and chmod()
 * fails. InkShell's host has both: its answer to a stat carries them in the 7 bytes that a WASI filestat leaves unused (putStat in
 * wasi-stats.js), so a stat costs nothing more; a change is a request on /dev/inksoc (wasi-spawn.js), made by the program's own Linux
 * process: Linux decides who may, and its error comes back here.
 * A program takes part when it is linked with $MODES (tools/wasm-tools/build.sh): the linker sends its calls to the __wrap_ ones.
 * On a page or a guest from before, the calls succeed and change nothing, as compat_chmod() always did. */
#include <errno.h>
#include <fcntl.h>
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
  snprintf(t, sizeof t, "{\"op\":\"%s\",\"fd\":%d%s", op, f, args);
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
mode_t __wrap_umask(mode_t m)
{
  char a[48], ans[256]; snprintf(a, sizeof a, "{\"op\":\"umask\",\"mask\":%u}", (unsigned)m & 0777);
  return (mode_t)(ask(a, ans, sizeof ans) ? 022 : ink_num(ans, "mask", 022));
}
