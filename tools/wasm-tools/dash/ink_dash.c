/* dash on WASI (item SH-WASM, measure): what wasi-libc lacks. A WebAssembly program cannot copy itself (no fork), so a simple
   external command starts through the host channel (compat_spawn) and pipelines, subshells, & and $(...) report "Cannot fork".
   Signals: only signal()/raise(). MIT, InkShell. */
#include <errno.h>
#include <signal.h>
#include <sys/types.h>
#include <wasi/api.h>
#include "compat.h"
#include "sys/wait.h"
#include "ink_dash.h"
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
int kill(pid_t p, int s) { (void)p; (void)s; errno = ENOSYS; return -1; }
int pipe(int f[2]) { (void)f; errno = ENOSYS; return -1; }
int dup(int f) { (void)f; errno = ENOSYS; return -1; }
int dup2(int f, int g) { if (f == g) return g; int e = __wasi_fd_renumber(f, g); if (e) { errno = e; return -1; } return g; }
int execve(const char *p, char *const a[], char *const e[]) { (void)p; (void)a; (void)e; errno = ENOSYS; return -1; }
pid_t vfork(void) { errno = ENOSYS; return -1; }
pid_t getpgrp(void) { return 1; }
int setpgid(pid_t p, pid_t g) { (void)p; (void)g; return 0; }
pid_t tcgetpgrp(int f) { (void)f; errno = ENOTTY; return -1; }
int tcsetpgrp(int f, pid_t p) { (void)f; (void)p; errno = ENOTTY; return -1; }
pid_t wait3(int *st, int fl, struct rusage *ru) { (void)ru; return waitpid(-1, st, fl & WNOHANG); }
pid_t ink_dash_spawn(char **argv, char **envp)
{
  int io[3] = { COMPAT_INHERIT, COMPAT_INHERIT, COMPAT_INHERIT };
  return compat_spawn(argv, envp, NULL, io);
}
