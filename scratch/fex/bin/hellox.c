#include <stdio.h>
#include <time.h>
int main(void){ struct timespec a,b; clock_gettime(CLOCK_MONOTONIC,&a);
  volatile unsigned s=0; for(unsigned i=0;i<100000000u;i++) s+=i*i;
  clock_gettime(CLOCK_MONOTONIC,&b);
  printf("hello-x64 sum=%u loop_ms=%ld\n",s,(long)((b.tv_sec-a.tv_sec)*1000+(b.tv_nsec-a.tv_nsec)/1000000)); return 0;}
