/* fresh-code probe for the unkernel: does freshly written aarch64 code run, and does a rewrite take effect? */
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
#include <sys/syscall.h>
#include <time.h>
typedef int (*fn)(void);
typedef void (*flushfn)(void *);
static flushfn flush; /* dc cvau,x0; dsb ish; ic ivau,x0; dsb ish; isb; ret (built at start: tcc has no arm64 inline asm) */
static void mkflush(void){ unsigned *f = mmap(0,4096,PROT_READ|PROT_WRITE,MAP_PRIVATE|MAP_ANONYMOUS,-1,0);
  unsigned c[]={0xd50b7b20u,0xd5033b9fu,0xd50b7520u,0xd5033b9fu,0xd5033fdfu,0xd65f03c0u}; memcpy(f,c,sizeof c);
  mprotect(f,4096,PROT_READ|PROT_EXEC); flush=(flushfn)f; }
static void put(unsigned *p, int v){ p[0]=0x52800000u|((unsigned)v<<5); p[1]=0xd65f03c0u; /* mov w0,#v ; ret */ flush(p); }
int main(void){
  int ok=0, bad=0; mkflush();
  /* 1: anonymous RWX, write, run, rewrite same address, run (hot: 2000 rewrites) */
  unsigned *a = mmap(0, 65536, PROT_READ|PROT_WRITE|PROT_EXEC, MAP_PRIVATE|MAP_ANONYMOUS, -1, 0);
  if (a==MAP_FAILED){ perror("mmap rwx"); bad++; } else {
    for (int i=0;i<2000;i++){ put(a, i&0xffff); int r=((fn)a)(); if (r==(i&0xffff)) ok++; else { if(bad<3) printf("rwx rewrite %d got %d\n",i,r); bad++; } }
    printf("rwx-rewrite ok=%d bad=%d\n", ok, bad);
  }
  /* 2: W^X flip: RW write, mprotect RX, run; mprotect RW, rewrite, RX, run */
  int ok2=0,bad2=0; unsigned *b = mmap(0, 4096, PROT_READ|PROT_WRITE, MAP_PRIVATE|MAP_ANONYMOUS, -1, 0);
  for (int i=0;i<500;i++){ mprotect(b,4096,PROT_READ|PROT_WRITE); put(b,i+7); mprotect(b,4096,PROT_READ|PROT_EXEC); int r=((fn)b)(); if(r==i+7) ok2++; else bad2++; }
  printf("wx-flip ok=%d bad=%d\n", ok2, bad2);
  /* 3: dual mapping (memfd): write through the RW view, run from the RX view */
  int ok3=0,bad3=0; int fd = syscall(SYS_memfd_create, "jit", 0);
  if (fd<0 || ftruncate(fd,4096)) { printf("memfd failed\n"); bad3=-1; } else {
    unsigned *w = mmap(0,4096,PROT_READ|PROT_WRITE,MAP_SHARED,fd,0); unsigned *x = mmap(0,4096,PROT_READ|PROT_EXEC,MAP_SHARED,fd,0);
    if (w==MAP_FAILED||x==MAP_FAILED){ printf("dual mmap failed\n"); bad3=-1; }
    else for (int i=0;i<500;i++){ put(w,i+3); flush(x); int r=((fn)x)(); if(r==i+3) ok3++; else { if(bad3<3) printf("dual %d got %d\n",i,r); bad3++; } }
  }
  printf("dual-map ok=%d bad=%d\n", ok3, bad3);
  printf("JITPROBE %s\n", (bad==0&&bad2==0&&bad3==0)?"OK":"FAIL");
  return 0;
}
