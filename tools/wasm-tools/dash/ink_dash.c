/* dash on WASI (items SH-WASM, SH-WASM2): what wasi-libc lacks. A WebAssembly program cannot copy itself (no fork):
   external commands start through the host channel "/dev/inksoc" (wasi.js ctlCall: spawn, wait, kill, dup, dup2, pipe),
   and a pipeline's elements run one after the other in this shell with their stdin/stdout on the pipes (jobs.c, eval.c
   patches), external ones started without waiting. Signals: only signal()/raise(); kill of itself runs its handler here. MIT, InkShell. */
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>
#include <wasi/api.h>
#include "sys/wait.h"
#include "ink_dash.h"
#undef fcntl

/* ---- the host channel ---- */
static int ch = -1;
char ink_dash_msg[160]; /* the host's words for the last failed request */
typedef struct { char *b; size_t n, cap; } buf;
static void put(buf *o, const char *s, size_t n)
{
  if (o->n + n + 1 > o->cap) {
    size_t c = o->cap ? o->cap * 2 : 1024; while (c < o->n + n + 1) c *= 2;
    char *b = realloc(o->b, c); if (!b) abort();
    o->b = b; o->cap = c;
  }
  memcpy(o->b + o->n, s, n); o->n += n; o->b[o->n] = 0;
}
static void puts_(buf *o, const char *s) { put(o, s, strlen(s)); }
static void putf(buf *o, const char *f, ...) { char t[96]; va_list a; va_start(a, f); vsnprintf(t, sizeof t, f, a); va_end(a); puts_(o, t); }
static void str(buf *o, const char *s)
{
  puts_(o, "\"");
  for (; *s; s++) {
    unsigned char c = (unsigned char)*s; char e[8];
    if (c == '"' || c == '\\') { e[0] = '\\'; e[1] = (char)c; put(o, e, 2); }
    else if (c < 0x20) { snprintf(e, sizeof e, "\\u%04x", c); puts_(o, e); }
    else put(o, (const char *)&c, 1);
  }
  puts_(o, "\"");
}
static long num(const char *a, const char *k, long def)
{
  char key[32]; snprintf(key, sizeof key, "\"%s\":", k);
  const char *p = strstr(a, key);
  return p ? strtol(p + strlen(key), NULL, 10) : def;
}
/* one request line -> its answer in ans; 0, or -1 with errno (and ink_dash_msg) */
static int ask(buf *q, char *ans, size_t cap)
{
  ink_dash_msg[0] = 0;
  if (ch < 0) {
    ch = open("/dev/inksoc", O_RDWR);
    if (ch < 0) { int e = errno; snprintf(ink_dash_msg, sizeof ink_dash_msg, "cannot open the host channel /dev/inksoc: %s", strerror(e)); free(q->b); errno = e; return -1; }
  }
  puts_(q, "\n");
  for (size_t o = 0; o < q->n;) { ssize_t w = write(ch, q->b + o, q->n - o); if (w <= 0) { int e = errno; free(q->b); snprintf(ink_dash_msg, sizeof ink_dash_msg, "host channel write: %s", strerror(e)); errno = e; return -1; } o += (size_t)w; }
  free(q->b);
  size_t n = 0;
  while (n + 1 < cap && (n == 0 || ans[n - 1] != '\n')) { ssize_t r = read(ch, ans + n, cap - 1 - n); if (r <= 0) { errno = EIO; snprintf(ink_dash_msg, sizeof ink_dash_msg, "host channel read failed"); return -1; } n += (size_t)r; }
  ans[n] = 0;
  long e = num(ans, "error", 0);
  if (e) {
    const char *m = strstr(ans, "\"msg\":\"");
    if (m) { m += 7; size_t k = strcspn(m, "\""); if (k >= sizeof ink_dash_msg) k = sizeof ink_dash_msg - 1; memcpy(ink_dash_msg, m, k); ink_dash_msg[k] = 0; }
    errno = (int)e; return -1;
  }
  return 0;
}

/* ---- processes ---- */
pid_t ink_dash_spawn(char **argv, char **envp)
{
  buf q = {0}; char ans[512], cwd[1024];
  puts_(&q, "{\"op\":\"spawn\",\"argv\":[");
  for (int i = 0; argv[i]; i++) { if (i) puts_(&q, ","); str(&q, argv[i]); }
  puts_(&q, "]");
  if (getcwd(cwd, sizeof cwd) && strcmp(cwd, "/")) { puts_(&q, ",\"cwd\":"); str(&q, cwd); }
  puts_(&q, ",\"env\":[");
  for (char **e = envp; e && *e; e++) { if (e != envp) puts_(&q, ","); str(&q, *e); }
  puts_(&q, "]}");
  if (ask(&q, ans, sizeof ans) < 0) return -1;
  return (pid_t)num(ans, "pid", -1);
}
/* BASH-WASM: the same with the program file apart from argv[0] (NULL = argv[0] on PATH) and stdin/stdout/stderr of the child:
   io[i] >= 0 = that descriptor of this program, -1 = inherited (this shell's 0/1/2 now), -2 = /dev/null */
pid_t ink_dash_spawn_io(const char *path, char **argv, char **envp, const int io[3])
{
  buf q = {0}; char ans[512], cwd[1024];
  static const char *const k[3] = { "stdin", "stdout", "stderr" };
  puts_(&q, "{\"op\":\"spawn\",\"argv\":[");
  for (int i = 0; argv[i]; i++) { if (i) puts_(&q, ","); str(&q, argv[i]); }
  puts_(&q, "]");
  if (path) { puts_(&q, ",\"path\":"); str(&q, path); }
  if (getcwd(cwd, sizeof cwd) && strcmp(cwd, "/")) { puts_(&q, ",\"cwd\":"); str(&q, cwd); }
  for (int i = 0; i < 3; i++) {
    if (io[i] >= 0) putf(&q, ",\"%s\":%d", k[i], io[i]);
    else if (io[i] == -2) putf(&q, ",\"%s\":\"null\"", k[i]);
  }
  puts_(&q, ",\"env\":[");
  for (char **e = envp; e && *e; e++) { if (e != envp) puts_(&q, ","); str(&q, *e); }
  puts_(&q, "]}");
  if (ask(&q, ans, sizeof ans) < 0) return -1;
  return (pid_t)num(ans, "pid", -1);
}
/* BASH-WASM: this program's process in the guest (wasi-libc's getpid says 42 for every program); 0 = unknown */
pid_t ink_dash_pid(void)
{
  buf q = {0}; char ans[128];
  puts_(&q, "{\"op\":\"pid\"}");
  if (ask(&q, ans, sizeof ans) < 0) return 0;
  return (pid_t)num(ans, "pid", 0);
}
/* statuses that wait3 (dash's dowait, any child) took: a pipeline element's pid is not in the job table, so its status is
   kept here for ink_dash_waitpid (the last 64) */
static struct { pid_t pid; int st; } seen[64];
static int nseen, oldest;
static pid_t ink_waitpid(pid_t p, int *s, int o)
{
  if (p > 0) for (int i = 0; i < nseen; i++) if (seen[i].pid == p) {
    if (s) *s = seen[i].st;
    seen[i].pid = 0; return p;
  }
  buf q = {0}; char ans[256];
  putf(&q, "{\"op\":\"wait\",\"pid\":%d%s}", (int)p, (o & WNOHANG) ? ",\"nohang\":true" : "");
  if (ask(&q, ans, sizeof ans) < 0) return -1;
  int st = (int)num(ans, "status", 0); pid_t r = (pid_t)num(ans, "pid", -1);
  if (s) *s = st;
  if (p == -1 && r > 0) {
    int k = nseen < 64 ? nseen++ : (oldest++ % 64);
    seen[k].pid = r; seen[k].st = st;
  }
  return r;
}
pid_t wait3(int *st, int fl, struct rusage *ru) { (void)ru; return ink_waitpid(-1, st, fl & WNOHANG); }
pid_t ink_dash_wait(pid_t p, int *st, int nohang) { return ink_waitpid(p, st, nohang ? WNOHANG : 0); } /* BASH-WASM */
pid_t ink_dash_waitpid(pid_t p, int *st) { pid_t r; while ((r = ink_waitpid(p, st, 0)) < 0 && errno == EINTR); return r; }
/* SH-SIG: a signal to this shell itself ($$ = getpid(), or 0 = its group) runs here, as on Linux: a trap's handler, nothing
   when ignored, or the default action (end with 128 + sig; stop/continue/child/winch/urg: nothing, no job control).
   Sent to the guest it would hit the stub process and break the host channel. */
int kill(pid_t p, int s)
{
  if (p == 0 || p == getpid()) {
    if (s <= 0 || s >= 32) { if (s == 0) return 0; errno = EINVAL; return -1; }
    if (s == SIGKILL) _exit(128 + s);
    if (s == SIGSTOP) return 0;
    void (*h)(int) = signal(s, SIG_IGN);
    if (h == SIG_ERR) { errno = EINVAL; return -1; }
    signal(s, h);
    if (h == SIG_IGN) return 0;
    if (h != SIG_DFL) { h(s); return 0; }
    if (s == SIGCHLD || s == SIGCONT || s == SIGSTOP || s == SIGTSTP || s == SIGTTIN || s == SIGTTOU || s == SIGURG || s == SIGWINCH) return 0;
    _exit(128 + s);
  }
  buf q = {0}; char ans[128];
  putf(&q, "{\"op\":\"kill\",\"pid\":%d,\"sig\":%d}", (int)p, s);
  return ask(&q, ans, sizeof ans) < 0 ? -1 : 0;
}

/* ---- descriptors ---- */
static int fdop(const char *req)
{
  buf q = {0}; char ans[128];
  puts_(&q, req);
  if (ask(&q, ans, sizeof ans) < 0) return -1;
  return (int)num(ans, "fd", -1);
}
int dup(int f) { char t[64]; snprintf(t, sizeof t, "{\"op\":\"dup\",\"fd\":%d,\"min\":0}", f); return fdop(t); }
int dup2(int f, int g) { char t[64]; snprintf(t, sizeof t, "{\"op\":\"dup2\",\"from\":%d,\"to\":%d}", f, g); return fdop(t); }
int pipe(int f[2])
{
  buf q = {0}; char ans[128];
  puts_(&q, "{\"op\":\"pipe\"}");
  if (ask(&q, ans, sizeof ans) < 0) return -1;
  f[0] = (int)num(ans, "r", -1); f[1] = (int)num(ans, "w", -1);
  return 0;
}
int ink_fcntl(int fd, int cmd, ...)
{
  va_list a; va_start(a, cmd); int arg = va_arg(a, int); va_end(a);
  if (cmd == F_DUPFD || cmd == F_DUPFD_CLOEXEC) { char t[64]; snprintf(t, sizeof t, "{\"op\":\"dup\",\"fd\":%d,\"min\":%d}", fd, arg); return fdop(t); }
  if (cmd == F_SETFD) return 0; /* copies are close-on-exec already */
  if (cmd == F_GETFD) return 0;
  return fcntl(fd, cmd, arg);
}

/* ---- signals: only what wasi-libc emulates ---- */
int sigaction(int sig, const struct sigaction *a, struct sigaction *old)
{
  void (*prev)(int) = SIG_DFL;
  if (sig == SIGKILL || sig == SIGSTOP || sig <= 0 || sig >= 32) { errno = EINVAL; return -1; }
  if (a) { prev = signal(sig, a->sa_handler); if (prev == SIG_ERR) prev = SIG_DFL; }
  if (old) { old->sa_handler = prev; old->sa_flags = 0; old->sa_mask = 0; }
  return 0;
}
int sigemptyset(sigset_t *s) { *s = 0; return 0; }
int sigfillset(sigset_t *s) { *s = (sigset_t)~0u; return 0; }
int sigaddset(sigset_t *s, int n) { *s |= 1u << (n & 31); return 0; }
int sigdelset(sigset_t *s, int n) { *s &= ~(1u << (n & 31)); return 0; }
int sigismember(const sigset_t *s, int n) { return (*s >> (n & 31)) & 1; }
int sigprocmask(int how, const sigset_t *s, sigset_t *old) { (void)how; (void)s; if (old) *old = 0; return 0; }
int sigsuspend(const sigset_t *s) { (void)s; errno = EINTR; return -1; }
/* EXEC-SELF: no exec in place in WebAssembly: the program is started from file p under the name a[0], with this shell's
   descriptors 0/1/2, and this shell ends with its status. Comes back only when it could not start (errno from the host). */
int execve(const char *p, char *const a[], char *const e[])
{
  static const int inherited[3] = { -1, -1, -1 };
  int st = 0;
  pid_t pid = ink_dash_spawn_io(p, (char **)a, (char **)e, inherited);
  if (pid < 0) return -1;
  if (ink_dash_waitpid(pid, &st) < 0) _exit(127);
  _exit(WIFSIGNALED(st) ? 128 + WTERMSIG(st) : WEXITSTATUS(st));
}
pid_t vfork(void) { errno = ENOSYS; return -1; }
pid_t getpgrp(void) { return 1; }
int setpgid(pid_t p, pid_t g) { (void)p; (void)g; return 0; }
pid_t tcgetpgrp(int f) { (void)f; errno = ENOTTY; return -1; }
int tcsetpgrp(int f, pid_t p) { (void)f; (void)p; errno = ENOTTY; return -1; }
