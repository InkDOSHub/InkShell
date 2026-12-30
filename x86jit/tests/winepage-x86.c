/* X86-WINE-PAGE step 4 test (MIT): x86jit's Wine memory mode (X86_MEM=wine) on the page path (x86run). Static x86-64
 * musl. One line per check; m3-inkshell.mjs runs it in the shell with and without X86_MEM=wine.
 *   hold S : a live Wine-sized process for S seconds (memory budget: how many fit in one page)
 *   probe  : "probe: x86jit=1 wine=1" when this process runs on x86jit (its /proc/self/comm is the stub's)
 *            in the Wine layout (an mmap(NULL) lands in area H, 8 GB .. 10 GB)
 *   (none) : Wine-like maps (KUSER_SHARED_DATA at 0x7ffe0000, a 1 GB PROT_NONE low reserve with a committed part, an
 *            mmap(NULL) block), then fork: the child must see them and its writes must not reach the parent; then
 *            fork + execve, posix_spawn and vfork + execve of this program's probe (an x86 ELF: in Wine mode it must
 *            stay on x86jit, in Wine mode); then N forks + exit + wait timed. */
#define _GNU_SOURCE
#include <errno.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifndef MAP_FIXED_NOREPLACE
#define MAP_FIXED_NOREPLACE 0x100000
#endif
extern char **environ;
static char *self;
/* on x86jit this process is the guest stub (x86run or /usr/lib/inksoc/inkwasi), so the kernel names it so in /proc/self/comm;
   under qemu-x86_64 (binfmt_misc) it is this program's name. Before X86-BRIDGE-SIG (#1063) x86jit's getpid answered 1000. */
static int on_x86jit(void) {
  char c[32] = { 0 };
  FILE *f = fopen("/proc/self/comm", "r");
  if (f) { if (!fgets(c, sizeof c, f)) c[0] = 0; fclose(f); }
  return getpid() == 1000 || !strcmp(c, "inkwasi\n") || !strcmp(c, "x86run\n");
}
static int probe(void) {
  char *p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  uintptr_t a = (uintptr_t)p;
  printf("probe: x86jit=%d wine=%d\n", on_x86jit(), p != MAP_FAILED && a >= 0x200000000UL && a < 0x300000000UL);
  return 0;
}
static int status(pid_t p) {
  int st;
  if (p <= 0 || waitpid(p, &st, 0) != p) return -1;
  return WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st);
}
int main(int argc, char **argv) {
  self = argv[0];
  if (argc > 1 && !strcmp(argv[1], "probe")) return probe();
  if (argc > 2 && !strcmp(argv[1], "hold")) {
    /* hold S: a Wine-sized live process (KUSER at 0x7ffe0000, 20 MB touched in an mmap(NULL) view) for S seconds */
    char *ku = mmap((void *)0x7ffe0000UL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
    char *v = mmap(0, 20 << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (v == MAP_FAILED) return printf("hold: map failed\n"), 1;
    memset(v, 1, 20 << 20);
    if (ku != MAP_FAILED) ku[0] = 1; /* the flat layout (mode off) has no 0x7ffe0000: the view only */
    printf("hold: ready\n");
    fflush(stdout);
    sleep(atoi(argv[2]));
    return 0;
  }
  int n = argc > 1 ? atoi(argv[1]) : 10;
  setvbuf(stdout, 0, _IONBF, 0);
  probe();
  /* Wine-like maps: KUSER_SHARED_DATA (fixed, area L), a low PROT_NONE reserve with a committed part, a view (area H) */
  char *kuser = mmap((void *)0x7ffe0000UL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
  char *res = mmap((void *)0x20000000UL, 1UL << 30, PROT_NONE,
                   MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE | MAP_NORESERVE, -1, 0);
  char *view = mmap(0, 1 << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  pid_t p;
  int maps = kuser == (void *)0x7ffe0000UL && res == (void *)0x20000000UL && view != MAP_FAILED;
  char *com = res + (256UL << 20);
  int prot = maps && !mprotect(com, 65536, PROT_READ | PROT_WRITE);
  printf("maps: kuser %s, reserve %s, view %s, commit %s\n", kuser == (void *)0x7ffe0000UL ? "ok" : "FAIL",
         res == (void *)0x20000000UL ? "ok" : "FAIL", view != MAP_FAILED ? "ok" : "FAIL", prot ? "ok" : "FAIL");
  if (!maps || !prot) goto exec; /* the flat window (mode off) has no room for them */
  memset(kuser, 'K', 4096);
  memset(view, 'V', 1 << 20);
  memset(com, 'C', 65536);
  char *heap = malloc(100000);
  memset(heap, 'M', 100000);
  p = fork();
  if (p == 0) {
    int ok = kuser[0] == 'K' && kuser[4095] == 'K' && view[0] == 'V' && view[(1 << 20) - 1] == 'V' && com[0] == 'C' &&
             com[65535] == 'C' && heap[0] == 'M' && heap[99999] == 'M';
    kuser[0] = view[0] = com[0] = heap[0] = 'x';
    _exit(ok ? 21 : 22);
  }
  int c = status(p);
  printf("fork: child sees the maps %s, parent keeps its own %s\n", c == 21 ? "yes" : c == 22 ? "NO" : "?",
         kuser[0] == 'K' && view[0] == 'V' && com[0] == 'C' && heap[0] == 'M' ? "yes" : "NO");
exec:;
  /* the exec'd program: the same file with "probe" */
  char *av[] = {self, "probe", 0};
  p = fork();
  if (p == 0) {
    execve(self, av, environ);
    _exit(127);
  }
  printf("fork + execve: exit %d\n", status(p));
  pid_t sp;
  int e = posix_spawn(&sp, self, 0, 0, av, environ);
  printf("posix_spawn: err %d exit %d\n", e, e ? -1 : status(sp));
  p = vfork();
  if (p == 0) {
    execve(self, av, environ);
    _exit(127);
  }
  printf("vfork + execve: exit %d\n", status(p));
  /* N forks + exit + wait, timed */
  struct timespec a, b;
  clock_gettime(CLOCK_MONOTONIC, &a);
  int ok = 0;
  for (int i = 0; i < n; i++)
    if (status(fork() ?: (_exit(0), 0)) == 0) ok++;
  clock_gettime(CLOCK_MONOTONIC, &b);
  long us = (b.tv_sec - a.tv_sec) * 1000000L + (b.tv_nsec - a.tv_nsec) / 1000;
  printf("forkwait: %d/%d, %ld us per fork\n", ok, n, ok ? us / ok : 0);
  return 0;
}
