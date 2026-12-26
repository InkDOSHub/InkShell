// X86-GLIBC: a glibc-built dynamic program (gcc on a glibc host) run through gcompat: argv[0] and AT_EXECFN stay the program's,
// readlink(/proc/self/exe) is absolute (D547 X86-RELPATH: glibc's $ORIGIN asserts it), and system() starts the guest's own
// /bin/sh (aarch64), which must not get the x86-64 libgcompat preloaded.
#include <stdio.h>
#include <stdlib.h>
#include <sys/auxv.h>
#include <unistd.h>
int main(int argc, char **argv)
{
  char exe[4096];
  ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
  exe[n > 0 ? n : 0] = 0;
  printf("glibc argv0=%s execfn=%s argc=%d exe=%s\n", argv[0], (char *)getauxval(AT_EXECFN), argc, exe);
  fflush(stdout);
  int r = system("echo SYS-OK; echo \"child LD_PRELOAD=[$LD_PRELOAD]\"");
  printf("system=%d\n", r);
  return r == 0 ? 0 : 1;
}
