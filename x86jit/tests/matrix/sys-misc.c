// x86-matrix row sys-misc: chdir/fchdir, faccessat2, time, flock, sigaltstack, prctl name (X86-STEAM-SYS1).
// Each line is the same natively and under x86run: results and errno only, no paths that differ by machine and no
// absolute times. MIT, clean room: written from the Linux man pages of these calls.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

static void say(const char *what, long r) { printf("%s = %ld%s%s\n", what, r, r < 0 ? " errno " : "", r < 0 ? strerrorname_np(errno) : ""); }

int main(int argc, char **argv) {
  char cwd[256], self[4096];
  (void)argc;
  int f = open(argv[0], O_RDONLY); // before any chdir: argv[0] may be relative
  if (f < 0 || !getcwd(cwd, sizeof cwd)) return 2;
  snprintf(self, sizeof self, "%s/%s", argv[0][0] == '/' ? "" : cwd, argv[0]); // the program file, absolute
  // chdir, fchdir and relative paths
  say("chdir /tmp", chdir("/tmp"));
  printf("getcwd %s\n", getcwd(cwd, sizeof cwd));
  say("chdir /", chdir("/"));
  int d = open("tmp", O_RDONLY | O_DIRECTORY);
  printf("open tmp relative %s\n", d >= 0 ? "ok" : strerrorname_np(errno));
  say("chdir usr", chdir("usr"));
  say("access bin relative", access("bin", F_OK));
  say("fchdir tmp", fchdir(d));
  printf("getcwd %s\n", getcwd(cwd, sizeof cwd));
  say("chdir ..", chdir(".."));
  printf("getcwd %s\n", getcwd(cwd, sizeof cwd));
  say("chdir missing", chdir("/no-such-dir-x86run"));
  say("chdir file", chdir(self));
  say("chdir empty", chdir(""));
  say("fchdir file", fchdir(f));
  say("fchdir bad fd", fchdir(999));
  // faccessat2 (the raw syscall: glibc may fall back to faccessat)
  say("faccessat2 /tmp", syscall(439, AT_FDCWD, "/tmp", F_OK, 0));
  say("faccessat2 AT_EACCESS", syscall(439, AT_FDCWD, "/tmp", F_OK, AT_EACCESS));
  say("faccessat2 nofollow", syscall(439, AT_FDCWD, "/tmp", F_OK, AT_SYMLINK_NOFOLLOW));
  say("faccessat2 missing", syscall(439, AT_FDCWD, "/no-such-dir-x86run", F_OK, 0));
  say("faccessat2 bad flag", syscall(439, AT_FDCWD, "/tmp", F_OK, 0x8));
  say("faccessat2 bad mode", syscall(439, AT_FDCWD, "/tmp", 0x10, 0));
  // time (the raw syscall: glibc's time() may use the vDSO)
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  long t2 = 0, t = syscall(SYS_time, &t2);
  printf("time within 5 s of clock_gettime %s, stored %s\n", labs(t - ts.tv_sec) <= 5 ? "yes" : "no", t2 == t ? "same" : "differs");
  // flock
  say("flock LOCK_SH", flock(f, LOCK_SH));
  say("flock LOCK_EX|LOCK_NB", flock(f, LOCK_EX | LOCK_NB));
  say("flock LOCK_UN", flock(f, LOCK_UN));
  say("flock bad op", flock(f, 0x10));
  say("flock bad fd", flock(999, LOCK_SH));
  // sigaltstack
  static char buf[65536];
  stack_t ss, old;
  say("sigaltstack query", sigaltstack(NULL, &old));
  printf("  flags %d\n", old.ss_flags);
  ss = (stack_t){.ss_sp = buf, .ss_flags = 0, .ss_size = sizeof buf};
  say("sigaltstack set", sigaltstack(&ss, NULL));
  say("sigaltstack query", sigaltstack(NULL, &old));
  printf("  flags %d, same sp %s, size %zu\n", old.ss_flags, old.ss_sp == buf ? "yes" : "no", old.ss_size);
  ss.ss_size = 100;
  say("sigaltstack too small", sigaltstack(&ss, NULL));
  ss = (stack_t){.ss_flags = 5};
  say("sigaltstack bad flags", sigaltstack(&ss, NULL));
  ss = (stack_t){.ss_flags = SS_DISABLE};
  say("sigaltstack disable", sigaltstack(&ss, NULL));
  sigaltstack(NULL, &old);
  printf("  flags %d\n", old.ss_flags);
  // prctl thread name
  char name[17] = {0};
  say("prctl PR_SET_NAME", prctl(PR_SET_NAME, "abcdefghijklmnopqrstuv"));
  say("prctl PR_GET_NAME", prctl(PR_GET_NAME, name));
  printf("  name %s\n", name);
  say("prctl unknown", prctl(9999, 0, 0, 0, 0));
  return 0;
}
