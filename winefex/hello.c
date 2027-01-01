#include <windows.h>
#include <stdio.h>
int main(void){
  LARGE_INTEGER f,a,b; QueryPerformanceFrequency(&f); QueryPerformanceCounter(&a);
  volatile unsigned s=0; for(unsigned i=0;i<100000000u;i++) s+=i*i;   /* ~0.1-0.3 s natively: shows emulation speed */
  QueryPerformanceCounter(&b);
  printf("hello-exe bits=%d sum=%u loop_ms=%lld\n",(int)(sizeof(void*)*8),s,(long long)((b.QuadPart-a.QuadPart)*1000/f.QuadPart));
  return 0;}
