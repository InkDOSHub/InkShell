/* X86-WINE-PROC step 2a test (MIT): process creation as Wine uses it, from a static x86-64 program (glibc or musl).
 * Built twice by tests/proc2.mjs: without -DCHILD (the parent, every check below) and with -DCHILD (another program
 * that posix_spawn and execve start). Output is deterministic: no raw pids, children print only at sync points.
 * usage: proc2-x86 CHILD_PROG SELF_PROG TMPDIR */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;

#ifdef CHILD
/* the spawned program: argv, one env var, cwd, then exit 5 */
int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IONBF, 0);
  printf("child argc %d:", argc);
  for (int i = 1; i < argc; i++) printf(" [%s]", strchr(argv[i], '/') ? strrchr(argv[i], '/') + 1 : argv[i]);
  const char *v = getenv("P2VAR");
  printf(" P2VAR=%s HOME=%s\n", v ? v : "(none)", getenv("HOME") ? "set" : "unset");
  return 5;
}
#else
static void say(const char *what, int ok) { printf("%s: %s\n", what, ok ? "yes" : "no"); }
static const char *wstat(int st) {
  static char b[64];
  if (WIFEXITED(st)) snprintf(b, sizeof b, "exited %d", WEXITSTATUS(st));
  else if (WIFSIGNALED(st)) snprintf(b, sizeof b, "killed by signal %d", WTERMSIG(st));
  else snprintf(b, sizeof b, "other 0x%x", st);
  return b;
}
static int g_static = 11;
static volatile sig_atomic_t got_usr1;
static void on_usr1(int s) { (void)s; got_usr1 = 1; }

/* the image that execve starts (argv[1] == "exec-check"): what survived the exec */
static int exec_check(void) {
  char cwd[256];
  printf("exec: cwd ends in /p2dir: %s\n", getcwd(cwd, sizeof cwd) && strstr(cwd, "/p2dir") ? "yes" : "no");
  const char *v = getenv("P2VAR");
  printf("exec: P2VAR=%s, OLDVAR %s\n", v ? v : "(none)", getenv("OLDVAR") ? "kept" : "gone");
  printf("exec: CLOEXEC fd 10: %s\n", fcntl(10, F_GETFD) < 0 && errno == EBADF ? "closed" : "open");
  char b[8] = { 0 };
  int k = read(11, b, 5);
  printf("exec: plain fd 11: %s, reads [%.*s]\n", fcntl(11, F_GETFD) >= 0 ? "open" : "closed", k > 0 ? k : 0, b);
  return 42;
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IONBF, 0);
  if (argc > 1 && !strcmp(argv[1], "exec-check")) return exec_check();
  if (argc < 4) return 2;
  const char *child = argv[1], *self = argv[2], *tmp = argv[3];
  int st, fd[2], back[2];
  pid_t me = getpid(), p;

  /* 1. pids */
  say("getpid > 1", me > 1);
  say("getppid > 0", getppid() > 0);

  /* 2. fork + wait4 + exit code; the child sees its own pid and the parent as ppid; memory is a copy */
  int *heap = malloc(64);
  *heap = 21;
  char *fixed = mmap((void *)0x30000000, 1 << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
  if (fixed != MAP_FAILED) memset(fixed, 0x5a, 1 << 20);
  if (pipe(fd)) return 3;
  p = fork();
  if (p < 0) printf("fork: errno %d\n", errno);
  if (p == 0) {
    char r[4] = { getpid() != me && getpid() > 1, getppid() == me, *heap == 21 && g_static == 11,
                  fixed != MAP_FAILED && fixed[0] == 0x5a && fixed[(1 << 20) - 1] == 0x5a };
    *heap = 99;
    g_static = 99;
    write(fd[1], r, 4);
    _exit(7);
  }
  if (p > 0) {
    char r[4] = { 0 };
    int k = read(fd[0], r, 4);
    pid_t w = wait4(p, &st, 0, 0);
    say("fork: child read 4 bytes from the pipe", k == 4);
    say("fork: child pid is new", r[0]);
    say("fork: child getppid == parent getpid", r[1]);
    say("fork: child sees the parent's heap and data", r[2]);
    say("fork: child sees a MAP_FIXED map at 0x30000000", r[3]);
    say("fork: parent memory unchanged by the child", *heap == 21 && g_static == 11);
    printf("fork: wait4 returns the pid: %s, status %s\n", w == p ? "yes" : "no", wstat(st));
  }
  close(fd[0]);
  close(fd[1]);

  /* 3. pipes both ways, EOF when the last writer closes, WNOHANG while the child runs */
  if (pipe(fd) || pipe(back)) return 3;
  p = fork();
  if (p == 0) {
    close(fd[1]);
    close(back[0]);
    char b[64];
    int n, tot = 0;
    while ((n = read(fd[0], b, sizeof b)) > 0) {
      for (int i = 0; i < n; i++) b[i] = b[i] >= 'a' && b[i] <= 'z' ? b[i] - 32 : b[i];
      write(back[1], b, n);
      tot += n;
    }
    char e[32];
    int k = snprintf(e, sizeof e, "|eof after %d", tot);
    write(back[1], e, k);
    _exit(n == 0 ? 0 : 1);
  }
  if (p > 0) {
    close(fd[0]);
    close(back[1]);
    printf("pipe: WNOHANG while the child reads: %d\n", (int)waitpid(p, &st, WNOHANG));
    write(fd[1], "ping pong", 9);
    close(fd[1]);
    char b[128];
    int n, got = 0;
    while ((n = read(back[0], b + got, sizeof b - 1 - got)) > 0) got += n;
    b[got] = 0;
    waitpid(p, &st, 0);
    printf("pipe: parent got [%s], child %s\n", b, wstat(st));
    close(back[0]);
  }

  /* 4. signals: SIGTERM ends a child (WIFSIGNALED); a SIGUSR1 handler runs and sigsuspend returns EINTR */
  if (pipe(fd)) return 3;
  p = fork();
  if (p == 0) {
    write(fd[1], "r", 1);
    for (;;) pause();
  }
  if (p > 0) {
    char c;
    read(fd[0], &c, 1);
    printf("kill SIGTERM: %d\n", kill(p, SIGTERM));
    waitpid(p, &st, 0);
    printf("signal: child %s\n", wstat(st));
  }
  p = fork();
  if (p == 0) {
    sigset_t blk, none;
    sigemptyset(&blk);
    sigemptyset(&none);
    sigaddset(&blk, SIGUSR1);
    sigprocmask(SIG_BLOCK, &blk, 0);
    signal(SIGUSR1, on_usr1);
    write(fd[1], "r", 1);
    int r = sigsuspend(&none);
    _exit(got_usr1 && r == -1 && errno == EINTR ? 3 : 4); /* sigsuspend: no race with the kill */
  }
  if (p > 0) {
    char c;
    read(fd[0], &c, 1);
    kill(p, SIGUSR1);
    waitpid(p, &st, 0);
    printf("signal: SIGUSR1 handler ran, child %s\n", wstat(st));
  }
  close(fd[0]);
  close(fd[1]);
  /* SIGPIPE: writing to a pipe without a reader ends the writer */
  if (pipe(fd)) return 3;
  close(fd[0]);
  p = fork();
  if (p == 0) {
    write(fd[1], "x", 1);
    _exit(0);
  }
  if (p > 0) {
    waitpid(p, &st, 0);
    printf("sigpipe: child %s\n", wstat(st));
  }
  close(fd[1]);
  int kr = kill(0x7ffffff0, 0);
  printf("kill missing pid: %d errno %d\n", kr, errno);

  /* 5. several children, waitpid(-1), then ECHILD */
  int codes = 0;
  for (int i = 1; i <= 3; i++)
    if ((p = fork()) == 0) _exit(i);
  for (int i = 0; i < 3; i++)
    if (waitpid(-1, &st, 0) > 0 && WIFEXITED(st)) codes |= 1 << WEXITSTATUS(st);
  printf("waitpid(-1) x3: codes mask 0x%x\n", codes);
  int wr = waitpid(-1, &st, 0);
  printf("wait with no children: %d errno %d\n", wr, errno);

  /* 6. posix_spawn (clone(CLONE_VM|CLONE_VFORK)) of another program, its stdout into a pipe, argv and envp */
  if (pipe(fd)) return 3;
  posix_spawn_file_actions_t fa;
  posix_spawn_file_actions_init(&fa);
  posix_spawn_file_actions_adddup2(&fa, fd[1], 1);
  posix_spawn_file_actions_addclose(&fa, fd[0]);
  char *av[] = { "proc2-child", "one", "two words", 0 }, *ev[] = { "P2VAR=spawned", 0 };
  int e = posix_spawn(&p, child, &fa, 0, av, ev);
  close(fd[1]);
  char b[256];
  int n, got = 0;
  while ((n = read(fd[0], b + got, sizeof b - 1 - got)) > 0) got += n;
  b[got] = 0;
  if (!e) waitpid(p, &st, 0);
  printf("spawn: err %d, child %s, its stdout: %s", e, e ? "-" : wstat(st), got ? b : "(none)\n");
  close(fd[0]);
  char *mv[] = { "nope", 0 };
  e = posix_spawn(&p, "/nonexistent/p2", 0, 0, mv, ev);
  printf("spawn missing program: err %d\n", e);

  /* 7. vfork: the parent waits until the child execs or exits */
  p = vfork();
  if (p == 0) _exit(9);
  if (p > 0) {
    waitpid(p, &st, 0);
    printf("vfork + _exit: child %s\n", wstat(st));
  } else printf("vfork: errno %d\n", errno);
  p = vfork();
  if (p == 0) {
    char *a2[] = { "proc2-child", "via-vfork", 0 };
    execve(child, a2, ev);
    _exit(127);
  }
  if (p > 0) {
    waitpid(p, &st, 0);
    printf("vfork + execve: child %s\n", wstat(st));
  }

  /* 8. execve replaces the image: argv, envp and cwd as given, O_CLOEXEC fds closed, the others kept */
  char dir[512], file[512];
  snprintf(dir, sizeof dir, "%s/p2dir", tmp);
  snprintf(file, sizeof file, "%s/p2dir/data.txt", tmp);
  mkdir(dir, 0755);
  int wf = open(file, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  write(wf, "hello world", 11);
  close(wf);
  p = fork();
  if (p == 0) {
    int a = open(file, O_RDONLY | O_CLOEXEC), c = open(file, O_RDONLY);
    dup3(a, 10, O_CLOEXEC);
    dup2(c, 11);
    if (chdir(dir)) _exit(30);
    char *xa[] = { (char *)self, "exec-check", 0 }, *xe[] = { "P2VAR=after-exec", 0 };
    execve(self, xa, xe);
    _exit(31);
  }
  if (p > 0) {
    waitpid(p, &st, 0);
    printf("execve: child %s\n", wstat(st));
  }
  errno = 0;
  char *xa[] = { "x", 0 };
  int xr = execve("/nonexistent/p2", xa, ev);
  printf("execve missing: %d errno %d\n", xr, errno);
  /* a #! script whose interpreter is the child program */
  char script[512];
  snprintf(script, sizeof script, "%s/p2dir/script", tmp);
  wf = open(script, O_WRONLY | O_CREAT | O_TRUNC, 0755);
  dprintf(wf, "#!%s sarg\n", child);
  close(wf);
  p = fork();
  if (p == 0) {
    char *sa[] = { script, "x1", 0 };
    execve(script, sa, ev);
    _exit(32);
  }
  if (p > 0) {
    waitpid(p, &st, 0);
    printf("script: child %s\n", wstat(st));
  }

  /* 9. symbolic links: symlink, readlink, lstat, stat and open through the link */
  char link[512], buf[512];
  snprintf(link, sizeof link, "%s/p2dir/link", tmp);
  int r = symlink("data.txt", link);
  printf("symlink: %d errno %d\n", r, r ? errno : 0);
  ssize_t k = readlink(link, buf, sizeof buf);
  printf("readlink: %d [%.*s]\n", (int)k, k > 0 ? (int)k : 0, buf);
  struct stat ls, ss;
  int lr = lstat(link, &ls), sr = stat(link, &ss);
  printf("lstat: %d link %s size %d\n", lr, !lr && S_ISLNK(ls.st_mode) ? "yes" : "no", lr ? -1 : (int)ls.st_size);
  printf("stat: %d regular %s size %d\n", sr, !sr && S_ISREG(ss.st_mode) ? "yes" : "no", sr ? -1 : (int)ss.st_size);
  int lf = open(link, O_RDONLY);
  k = lf >= 0 ? read(lf, buf, 5) : -1;
  printf("open through the link: [%.*s]\n", k > 0 ? (int)k : 0, buf);
  if (lf >= 0) close(lf);
  r = symlink("other", link);
  printf("symlink again: %d errno %d\n", r, r ? errno : 0);
  k = readlink(file, buf, sizeof buf);
  printf("readlink of a file: %d errno %d\n", (int)k, k < 0 ? errno : 0);
  r = unlink(link);
  k = readlink(link, buf, sizeof buf);
  printf("unlink link: %d, readlink after: %d errno %d\n", r, (int)k, k < 0 ? errno : 0);
  unlink(script);
  unlink(file);
  rmdir(dir);

  /* 10. execve of the whole process: the last line comes from the new image */
  char *fa2[] = { "proc2-child", "final", 0 };
  execve(child, fa2, ev);
  printf("final execve failed: errno %d\n", errno);
  return 0;
}
#endif
