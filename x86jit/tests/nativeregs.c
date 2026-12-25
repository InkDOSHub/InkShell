// Run a program natively under ptrace and print its registers at exit
// (PTRACE_EVENT_EXIT) as JSON, plus the wall time. Linux x86-64 only.
#include <stdio.h>
#include <stdlib.h>
#include <signal.h>
#include <time.h>
#include <unistd.h>
#include <sys/ptrace.h>
#include <sys/user.h>
#include <sys/wait.h>

int main(int argc, char **argv) {
  if (argc < 2) { fprintf(stderr, "usage: nativeregs PROG\n"); return 2; }
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  pid_t pid = fork();
  if (pid == 0) {
    ptrace(PTRACE_TRACEME, 0, 0, 0);
    raise(SIGSTOP);
    execv(argv[1], argv + 1);
    _exit(127);
  }
  int st;
  waitpid(pid, &st, 0);
  ptrace(PTRACE_SETOPTIONS, pid, 0, PTRACE_O_TRACEEXIT | PTRACE_O_TRACEEXEC);
  ptrace(PTRACE_CONT, pid, 0, 0);
  struct user_regs_struct r;
  unsigned long long rsp0 = 0;
  for (;;) {
    waitpid(pid, &st, 0);
    if (WIFEXITED(st)) break;
    int ev = st >> 16;
    if (ev == PTRACE_EVENT_EXEC) { ptrace(PTRACE_GETREGS, pid, 0, &r); rsp0 = r.rsp; }
    if (ev == PTRACE_EVENT_EXIT) {
      clock_gettime(CLOCK_MONOTONIC, &t1);
      ptrace(PTRACE_GETREGS, pid, 0, &r);
      fprintf(stderr, "{\"rax\":\"%llx\",\"rcx\":\"%llx\",\"rdx\":\"%llx\",\"rbx\":\"%llx\",\"rspd\":\"%lld\","
        "\"rbp\":\"%llx\",\"rsi\":\"%llx\",\"rdi\":\"%llx\",\"r8\":\"%llx\",\"r9\":\"%llx\",\"r10\":\"%llx\","
        "\"r11\":\"%llx\",\"r12\":\"%llx\",\"r13\":\"%llx\",\"r14\":\"%llx\",\"r15\":\"%llx\",\"rip\":\"%llx\","
        "\"flags\":\"%llx\",\"orig_rax\":\"%llx\",\"ms\":%.1f}\n",
        r.rax, r.rcx, r.rdx, r.rbx, (long long)(r.rsp - rsp0), r.rbp, r.rsi, r.rdi, r.r8, r.r9, r.r10, r.r11,
        r.r12, r.r13, r.r14, r.r15, r.rip, r.eflags, r.orig_rax,
        (t1.tv_sec - t0.tv_sec) * 1e3 + (t1.tv_nsec - t0.tv_nsec) / 1e6);
    }
    ptrace(PTRACE_CONT, pid, 0, 0);
  }
  return 0;
}
