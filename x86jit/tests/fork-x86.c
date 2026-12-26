/* X86-M5 test (MIT): fork() from a static x86-64 program (musl). Prints one line per check; the "cap" line depends
 * on the host's cap of live children (x86run: 8), so it is printed last and compared on its own. */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <signal.h>
#include <sys/wait.h>
static int g = 1;
static int run(char *const av[]) {
  pid_t p = fork();
  if (p == 0) { execv(av[0], av); _exit(127); }
  int st; waitpid(p, &st, 0);
  return WIFEXITED(st) ? WEXITSTATUS(st) : -1;
}
/* -t N: time N rounds of fork + _exit + waitpid (X86-M5b: the cost of one fork) */
static int timed(int n) {
  struct timespec a, b;
  clock_gettime(CLOCK_MONOTONIC, &a);
  int ok = 0, st;
  for (int i = 0; i < n; i++) {
    pid_t p = fork();
    if (p == 0) _exit(0);
    if (p > 0 && waitpid(p, &st, 0) == p) ok++;
  }
  clock_gettime(CLOCK_MONOTONIC, &b);
  long us = (b.tv_sec - a.tv_sec) * 1000000L + (b.tv_nsec - a.tv_nsec) / 1000;
  printf("forkwait: %d/%d in %ld us = %ld us per fork\n", ok, n, us, ok ? us / ok : 0);
  return ok == n ? 0 : 1;
}
/* -k: kill 10 forked children (half wait on a pipe, half compute), then fork again: the killed ones must free their
 * places in the host's cap (X86-M5b) */
static int killed(void) {
  int fd[2], st, made = 0, gone = 0;
  pid_t kid[10];
  pipe(fd);
  for (int i = 0; i < 10; i++) {
    pid_t p = fork();
    if (p == 0) {
      if (i & 1) for (volatile unsigned long n = 0;; n++) {}
      char c; read(fd[0], &c, 1); _exit(0);
    }
    if (p > 0) kid[made++] = p;
  }
  for (int i = 0; i < made; i++) {
    kill(kid[i], SIGKILL);
    if (waitpid(kid[i], &st, 0) == kid[i] && WIFSIGNALED(st)) gone++;
  }
  close(fd[0]); close(fd[1]);
  int ok = 0;
  for (int i = 0; i < 3; i++) {
    pid_t p = fork();
    if (p == 0) _exit(5);
    if (p > 0 && waitpid(p, &st, 0) == p && WIFEXITED(st) && WEXITSTATUS(st) == 5) ok++;
  }
  printf("kill: %d/%d killed, then %d/3 forks\n", gone, made, ok);
  return gone == made && ok == 3 ? 0 : 1;
}
/* -h N S: hold N forked children alive for S seconds (X86-FORK-POOL: the page's memory with N live forks) */
static int hold(int n, int sec) {
  int made = 0, st;
  for (int i = 0; i < n; i++) {
    pid_t p = fork();
    if (p == 0) { sleep(sec); _exit(0); }
    if (p > 0) made++;
  }
  printf("hold: %d live\n", made);
  while (wait(&st) > 0) {}
  return made == n ? 0 : 1;
}
/* -z N: N rounds of two forks. The first child fills a 256 KB stack buffer (deep below the stack the parent used) with a
 * marker and exits; the second child, at the same depth, reads that buffer before writing it: none of the first child's
 * bytes may be there (X86-FORK-2: a fork child that reuses the last child's window must see nothing of it). Stack, not
 * mmap or brk: those zero what they hand out, the stack below sp is never handed out. */
#define DEEP (256 << 10)
static __attribute__((noinline)) int deep(int write) {
  volatile unsigned char b[DEEP];
  int seen = 0;
  if (write) for (int j = 0; j < DEEP; j++) b[j] = 0xa5;
  else for (int j = 0; j < DEEP; j += 61) seen += b[j] == 0xa5;
  return seen;
}
static int stale(int n) {
  int bad = 0, st;
  for (int i = 0; i < n; i++)
    for (int k = 0; k < 2; k++) {
      pid_t p = fork();
      if (p == 0) _exit(deep(k == 0) ? 1 : 0);
      waitpid(p, &st, 0);
      if (k == 1 && (!WIFEXITED(st) || WEXITSTATUS(st))) bad++;
    }
  printf("stale: %d of %d second children saw old bytes\n", bad, n);
  return bad ? 1 : 0;
}
int main(int argc, char **argv) {
  if (argc > 2 && !strcmp(argv[1], "-z")) return stale(atoi(argv[2]));
  if (argc > 3 && !strcmp(argv[1], "-h")) return hold(atoi(argv[2]), atoi(argv[3]));
  if (argc > 1 && !strcmp(argv[1], "-k")) return killed();
  if (argc > 2 && !strcmp(argv[1], "-t")) return timed(atoi(argv[2]));
  char *heap = malloc(1 << 20);
  strcpy(heap, "parent");
  setvbuf(stdout, 0, _IONBF, 0);
  int fd[2]; pipe(fd);
  pid_t p = fork();
  if (p < 0) { printf("fork: errno %d\n", errno); return 1; }
  if (p == 0) {
    g = 2; strcpy(heap, "child");
    char m[64]; int n = snprintf(m, sizeof m, "child sees g=%d heap=%s", g, heap);
    write(fd[1], m, n); _exit(7);
  }
  close(fd[1]);
  char buf[64] = { 0 }; int n = read(fd[0], buf, sizeof buf - 1); close(fd[0]);
  int st; waitpid(p, &st, 0);
  printf("pipe: [%.*s]\n", n > 0 ? n : 0, buf);
  printf("copy: parent g=%d heap=%s\n", g, heap);
  printf("wait: exit %d\n", WIFEXITED(st) ? WEXITSTATUS(st) : -1);
  char *echo[] = { "/bin/echo", "exec-in-child", 0 };
  printf("exec /bin/echo: exit %d\n", run(echo));
  if (argc > 1) { char *x[] = { argv[1], 0 }; printf("exec x86: exit %d\n", run(x)); }
  p = fork();
  if (p == 0) {
    pid_t q = fork();
    if (q == 0) _exit(3);
    int s2; waitpid(q, &s2, 0); _exit(10 + WEXITSTATUS(s2));
  }
  waitpid(p, &st, 0);
  printf("grandchild: exit %d\n", WEXITSTATUS(st));
  int ok = 0;
  for (int i = 0; i < 20; i++) {
    p = fork();
    if (p == 0) _exit(i);
    if (p > 0 && waitpid(p, &st, 0) == p && WEXITSTATUS(st) == i) ok++;
  }
  printf("loop: %d/20\n", ok);
  /* cap: 10 children held alive by a pipe at once; past the host's cap fork gives EAGAIN */
  pipe(fd);
  int made = 0, again = 0; pid_t kid[10];
  for (int i = 0; i < 10; i++) {
    p = fork();
    if (p == 0) { char c; close(fd[1]); read(fd[0], &c, 1); _exit(0); }
    if (p > 0) kid[made++] = p; else if (errno == EAGAIN) again++;
  }
  close(fd[1]); close(fd[0]);
  for (int i = 0; i < made; i++) waitpid(kid[i], &st, 0);
  printf("cap: %d forked, %d EAGAIN\n", made, again);
  return 0;
}
