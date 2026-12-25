// Single-step a native program with ptrace and print one line per instruction:
// "rip rax rcx rdx rbx rsp rbp rsi rdi r8..r15 eflags" (hex). usage: steptrace N PROG ARGS > trace
// Address randomization is off so brk and mmap addresses are stable.
#include <stdio.h>
#include <stdlib.h>
#include <signal.h>
#include <unistd.h>
#include <sys/personality.h>
#include <sys/ptrace.h>
#include <sys/user.h>
#include <sys/wait.h>
int main(int argc, char **argv) {
  long n = atol(argv[1]);
  pid_t pid = fork();
  if (pid == 0) {
    personality(ADDR_NO_RANDOMIZE);
    ptrace(PTRACE_TRACEME, 0, 0, 0);
    char *envp[] = { 0 };
    execve(argv[2], argv + 2, envp);
    _exit(127);
  }
  int st; waitpid(pid, &st, 0); // stopped at exec
  struct user_regs_struct r;
  for (long i = 0; i < n; i++) {
    if (ptrace(PTRACE_GETREGS, pid, 0, &r)) break;
    printf("%llx %llx %llx %llx %llx %llx %llx %llx %llx %llx %llx %llx %llx %llx %llx %llx %llx %llx\n", r.rip, r.rax, r.rcx, r.rdx,
      r.rbx, r.rsp, r.rbp, r.rsi, r.rdi, r.r8, r.r9, r.r10, r.r11, r.r12, r.r13, r.r14, r.r15, r.eflags);
    long word = ptrace(PTRACE_PEEKTEXT, pid, r.rip, 0);
    if ((word & 0xffff) == 0xa20f) { // cpuid: answer like the emulator (plain x86-64 up to SSE2)
      unsigned leaf = (unsigned)r.rax; unsigned long long a = 0, b = 0, c = 0, d = 0;
      if (leaf == 0) { a = 1; b = 0x756e6547; d = 0x49656e69; c = 0x6c65746e; }
      else if (leaf == 1) { a = 0x6f6; b = 0x10800; c = 0; d = 0x078bfbff & ~(1u << 28); }
      else if (leaf == 0x80000000) a = 0x80000001;
      else if (leaf == 0x80000001) { c = 1; d = (1u << 11) | (1u << 20) | (1u << 29); }
      r.rax = a; r.rbx = b; r.rcx = c; r.rdx = d; r.rip += 2;
      ptrace(PTRACE_SETREGS, pid, 0, &r);
      continue;
    }
    if (ptrace(PTRACE_SINGLESTEP, pid, 0, 0)) break;
    waitpid(pid, &st, 0);
    if (WIFEXITED(st)) break;
  }
  kill(pid, SIGKILL);
  return 0;
}
