/* X86-M5 test (MIT): fork() from a static x86-64 program (musl). Prints one line per check; the "cap" line depends
 * on the host's cap of live children (x86run: 8), so it is printed last and compared on its own. */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/wait.h>
static int g = 1;
static int run(char *const av[]) {
  pid_t p = fork();
  if (p == 0) { execv(av[0], av); _exit(127); }
  int st; waitpid(p, &st, 0);
  return WIFEXITED(st) ? WEXITSTATUS(st) : -1;
}
int main(int argc, char **argv) {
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
