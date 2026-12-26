// x86-matrix: plain C (printf, malloc, a file in /tmp), built static, static at 0x10000, dynamic now and dynamic lazy.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(int argc, char **argv) {
  char *p = malloc(1 << 20);
  memset(p, 7, 1 << 20);
  long s = 0;
  for (int i = 0; i < (1 << 20); i += 4096) s += p[i];
  FILE *f = fopen("/tmp/x86-matrix.txt", "w");
  if (f) { fprintf(f, "%ld\n", s); fclose(f); }
  printf("hello %s argc=%d sum=%ld\n", argc > 1 ? argv[1] : "-", argc, s);
  return 0;
}
