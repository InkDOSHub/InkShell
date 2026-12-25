#include <stdio.h>
#include <unistd.h>
int main(int argc, char **argv) {
  char cwd[256];
  printf("hello-dyn argc=%d", argc);
  for (int i = 1; i < argc; i++) printf(" [%s]", argv[i]);
  printf("\ncwd: %s\n", getcwd(cwd, sizeof cwd) ? cwd : "?");
  return 0;
}
