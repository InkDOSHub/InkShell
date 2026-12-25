/* X86-M4b test (MIT): execve from an x86-64 program: the stub becomes the new program. */
#include <stdio.h>
#include <unistd.h>
int main(void) { printf("before exec\n"); fflush(stdout); execl("/bin/echo", "echo", "exec-ok", (char *)0); perror("execl"); return 1; }
