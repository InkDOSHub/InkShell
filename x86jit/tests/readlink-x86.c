// PROTON-P1: readlink and realpath as Linux gives them (Wine finds ntdll.so through realpath of its own path).
// Prints one line per case; the test compares with the same program run natively.
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
static void rl(const char *p) {
  char b[PATH_MAX];
  ssize_t n = readlink(p, b, sizeof b - 1);
  if (n < 0) printf("readlink %s: errno %d\n", p, errno);
  else { b[n] = 0; printf("readlink %s: %s\n", p, b); }
}
static void rp(const char *p) {
  char b[PATH_MAX];
  if (!realpath(p, b)) printf("realpath %s: errno %d\n", p, errno);
  else printf("realpath %s: %s\n", p, b);
}
int main(int argc, char **argv) {
  const char *d = argc > 1 ? argv[1] : "/tmp/rl";
  char l[PATH_MAX], f[PATH_MAX], x[PATH_MAX], self[64];
  snprintf(f, sizeof f, "%s/file", d); snprintf(l, sizeof l, "%s/link", d); snprintf(x, sizeof x, "%s/missing", d);
  snprintf(self, sizeof self, "/proc/%d/exe", (int)getpid());
  rl(l); rl(f); rl(x); rp(l); rp(f);
  char e1[PATH_MAX], e2[PATH_MAX];
  ssize_t a = readlink("/proc/self/exe", e1, sizeof e1 - 1), b = readlink(self, e2, sizeof e2 - 1);
  e1[a > 0 ? a : 0] = 0; e2[b > 0 ? b : 0] = 0;
  char r1[PATH_MAX];
  printf("self exe absolute: %d\n", e1[0] == '/');
  printf("pid exe = self exe: %d\n", a > 0 && b > 0 && !strcmp(e1, e2));
  printf("realpath self exe = self exe: %d\n", realpath("/proc/self/exe", r1) && !strcmp(r1, e1));
  return 0;
}
