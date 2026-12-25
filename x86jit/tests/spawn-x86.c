/* X86-M4b test (MIT): system() and posix_spawn from a static x86-64 program (musl: clone(CLONE_VM|CLONE_VFORK) + execve). */
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/wait.h>
extern char **environ;
int main(int argc, char **argv) {
  const char *out = argc > 1 ? argv[1] : "/tmp/spawn-out.txt";
  fflush(stdout);
  int st = system("echo hi | wc -c");
  printf("system: exit %d\n", WIFEXITED(st) ? WEXITSTATUS(st) : -1);
  pid_t pid; char *t[] = { "true", 0 };
  int e = posix_spawn(&pid, "/bin/true", 0, 0, t, environ);
  if (!e) waitpid(pid, &st, 0);
  printf("spawn true: err %d exit %d\n", e, e ? -1 : WEXITSTATUS(st));
  char *f[] = { "false", 0 };
  e = posix_spawn(&pid, "/bin/false", 0, 0, f, environ);
  if (!e) waitpid(pid, &st, 0);
  printf("spawn false: err %d exit %d\n", e, e ? -1 : WEXITSTATUS(st));
  char *n[] = { "nope", 0 };
  e = posix_spawn(&pid, "/nonexistent/nope", 0, 0, n, environ);
  printf("spawn missing: err %s\n", e == 2 ? "ENOENT" : e ? "other" : "none");
  int fd = open(out, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  posix_spawn_file_actions_t fa; posix_spawn_file_actions_init(&fa); posix_spawn_file_actions_adddup2(&fa, fd, 1);
  char *ec[] = { "echo", "to-file", 0 };
  e = posix_spawn(&pid, "/bin/echo", &fa, 0, ec, environ);
  if (!e) waitpid(pid, &st, 0);
  close(fd);
  char buf[64] = { 0 }; fd = open(out, O_RDONLY); int k = read(fd, buf, sizeof buf - 1); close(fd);
  printf("spawn dup2 > file: err %d got [%.*s]\n", e, k > 0 ? (int)strcspn(buf, "\n") : 0, buf);
  return 0;
}
