// X86-STD-DF: the direction flag as Linux keeps it. memmove that overlaps upward (musl: std; rep movs; cld), a signal
// handler entered with DF clear and DF back after rt_sigreturn, and DF per thread. Prints the same natively and under
// run-node. MIT.
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/syscall.h>

static unsigned long flags(void) {
  unsigned long f;
  __asm__ volatile("pushfq; pop %0" : "=r"(f));
  return f;
}
static volatile unsigned long inHandler = 7;
static void onUsr1(int s) { (void)s; inHandler = (flags() >> 10) & 1; }

static volatile int ready, seen = 7;
static void *other(void *a) {
  (void)a;
  while (!ready) syscall(SYS_sched_yield);
  seen = (flags() >> 10) & 1; // this thread never set DF
  ready = 2;
  return 0;
}

int main(void) {
  static char b[20000];
  for (int i = 0; i < (int)sizeof b; i++) b[i] = (char)(i * 7 + 3);
  memmove(b + 3, b, 15000); // overlaps upward: copied from the end down
  memmove(b + 4096 + 8, b + 4096, 9000);
  unsigned long h = 0;
  for (int i = 0; i < (int)sizeof b; i++) h = h * 31 + (unsigned char)b[i];
  printf("memmove %lx\n", h);

  signal(SIGUSR1, onUsr1);
  long pid = getpid(), tid = syscall(SYS_gettid), r;
  unsigned long after;
  __asm__ volatile("std\n\tsyscall\n\tpushfq\n\tpop %1\n\tcld"
                   : "=a"(r), "=r"(after)
                   : "a"((long)SYS_tgkill), "D"(pid), "S"(tid), "d"((long)SIGUSR1)
                   : "rcx", "r11", "memory");
  printf("tgkill %ld, DF in the handler %lu, DF after it %lu\n", r, inHandler, (after >> 10) & 1);

  pthread_t t;
  pthread_create(&t, 0, other, 0);
  __asm__ volatile("std" ::: "memory");
  ready = 1;
  while (ready != 2) {
    long y;
    __asm__ volatile("syscall" : "=a"(y) : "a"((long)SYS_sched_yield) : "rcx", "r11", "memory");
  }
  unsigned long mine = (flags() >> 10) & 1;
  __asm__ volatile("cld" ::: "memory");
  pthread_join(t, 0);
  printf("thread DF %d, main DF %lu\n", seen, mine);
  return 0;
}
