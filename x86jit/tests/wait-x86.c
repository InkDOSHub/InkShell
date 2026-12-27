/* X86-SIGCHLD test (MIT): wait for children the way busybox ash's `wait` does: a SIGCHLD handler, then
 * wait4(-1, WNOHANG) and rt_sigsuspend until the handler ran. One line per check; same output natively. */
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>
static volatile sig_atomic_t got, code, cpid, cst;
static void onchld(int sig, siginfo_t *si, void *uc) {
  (void)uc;
  if (sig != SIGCHLD) return;
  got++;
  code = si->si_code;
  cpid = si->si_pid;
  cst = si->si_status;
}
static pid_t kid(int ex) {
  pid_t p = fork();
  if (p == 0) _exit(ex);
  return p;
}
/* reap what has exited; sleep in sigsuspend (SIGCHLD unblocked) until a handler ran when nothing had */
static pid_t reap(pid_t want, int *st, sigset_t *old) {
  for (;;) {
    pid_t r = waitpid(want, st, WNOHANG);
    if (r != 0) return r;
    int seen = got, e;
    while (got == seen) {
      e = sigsuspend(old);
      if (e != -1 || errno != EINTR) return printf("sigsuspend: %d errno %d\n", e, errno), -1;
    }
  }
}
int main(void) {
  struct sigaction sa, back;
  memset(&sa, 0, sizeof sa);
  sa.sa_sigaction = onchld;
  sa.sa_flags = SA_SIGINFO;
  sigaction(SIGCHLD, &sa, 0);
  sigaction(SIGCHLD, 0, &back);
  printf("sigaction kept: %s\n", back.sa_sigaction == onchld && (back.sa_flags & SA_SIGINFO) ? "yes" : "no");
  sigset_t blk, old;
  sigemptyset(&blk);
  sigaddset(&blk, SIGCHLD);
  sigprocmask(SIG_BLOCK, &blk, &old);
  int st;
  /* 1: one child, exit 0: sleep until its SIGCHLD handler ran, then wait4(WNOHANG) has it */
  pid_t p = kid(0), r;
  while (!got) sigsuspend(&old);
  r = waitpid(-1, &st, WNOHANG);
  printf("one: same pid %s, exit %d, handler ran %s\n", r == p ? "yes" : "no", WEXITSTATUS(st), got ? "yes" : "no");
  /* 2: exit code 7 reaches the parent and the handler's siginfo */
  got = 0;
  p = kid(7);
  while (!got) sigsuspend(&old);
  r = waitpid(-1, &st, WNOHANG);
  printf("seven: same pid %s, exit %d, siginfo pid %s code %d status %d\n", r == p ? "yes" : "no", WEXITSTATUS(st), cpid == p ? "ok" : "bad", code, cst);
  /* 3: three children, reaped in any order */
  int sum = 0, n = 0;
  for (int i = 1; i <= 3; i++) kid(i);
  while (n < 3 && reap(-1, &st, &old) > 0) n++, sum += WEXITSTATUS(st);
  printf("three: %d reaped, exit codes sum %d\n", n, sum);
  /* 4: `wait $!`: waitpid on one pid, while another child also exits */
  pid_t a = kid(4), b = kid(5);
  int sa1, sb1;
  pid_t rb = reap(b, &sb1, &old), ra = reap(a, &sa1, &old);
  printf("pid: b %s exit %d, a %s exit %d\n", rb == b ? "ok" : "bad", WEXITSTATUS(sb1), ra == a ? "ok" : "bad",
         WEXITSTATUS(sa1));
  /* 5: nothing left: ECHILD, not a hang */
  errno = 0;
  r = waitpid(-1, &st, WNOHANG);
  printf("none left: %d errno %s\n", r, errno == ECHILD ? "ECHILD" : "other");
  return 0;
}
