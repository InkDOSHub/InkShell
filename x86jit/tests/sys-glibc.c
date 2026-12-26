// X86-GLIBC: a glibc-built dynamic program (gcc on a glibc host) run through gcompat: argv[0] and AT_EXECFN stay the program's,
// and system() starts the guest's own /bin/sh (aarch64), which must not get the x86-64 libgcompat preloaded.
#include <stdio.h>
#include <stdlib.h>
#include <sys/auxv.h>
int main(int argc, char **argv)
{
  printf("glibc argv0=%s execfn=%s argc=%d\n", argv[0], (char *)getauxval(AT_EXECFN), argc);
  fflush(stdout);
  int r = system("echo SYS-OK; echo \"child LD_PRELOAD=[$LD_PRELOAD]\"");
  printf("system=%d\n", r);
  return r == 0 ? 0 : 1;
}
