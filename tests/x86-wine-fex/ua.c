// Item X86-WINE-FEX-CI: which aarch64 acquire/release/exclusive/atomic accesses fault when not aligned (SIGBUS)
#include <stdio.h>
#include <signal.h>
#include <setjmp.h>
#include <stdint.h>
static sigjmp_buf jb; static volatile int sig;
static void h(int s, siginfo_t *i, void *c){ sig=s; siglongjmp(jb,1); }
static _Alignas(64) unsigned char buf[128];
#define T(name, asmstr, off) do{ void *p=buf+(off); uint64_t v=0; sig=0; if(!sigsetjmp(jb,1)){ __asm__ volatile(asmstr : "=&r"(v) : "r"(p) : "memory"); } \
  printf("%-14s off=%-2d %s\n", name, (int)(off), sig==SIGBUS?"SIGBUS":sig==SIGSEGV?"SIGSEGV":sig?"SIG?":"ok"); }while(0)
int main(void){
  struct sigaction sa={0}; sa.sa_sigaction=h; sa.sa_flags=SA_SIGINFO; sigaction(SIGBUS,&sa,0); sigaction(SIGSEGV,&sa,0);
  T("ldr x", "ldr %0,[%1]", 4);
  T("ldar x", "ldar %0,[%1]", 4);
  T("ldar x", "ldar %0,[%1]", 1);
  T("ldar w", "ldar %w0,[%1]", 2);
  T("ldapr x", ".arch armv8.3-a\n ldapr %0,[%1]", 4);
  T("ldapr w", ".arch armv8.3-a\n ldapr %w0,[%1]", 2);
  T("stlr x", "mov %0,#0\n stlr %0,[%1]", 4);
  T("ldxr x", "ldxr %0,[%1]\n clrex", 4);
  T("casal x", ".arch armv8.1-a\n mov %0,#0\n casal %0,%0,[%1]", 4);
  T("ldaddal x", ".arch armv8.1-a\n mov %0,#0\n ldaddal %0,%0,[%1]", 4);
  T("ldapur x", ".arch armv8.4-a+rcpc2\n ldapur %0,[%1]", 4);
  return 0; }
