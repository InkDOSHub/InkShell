// JIT-BRIEF native shim (MIT): the runner's own libc.
#include <stdio.h>
#include <time.h>
typedef unsigned long long u64;
extern void run_benches(void);
u64 now_ns(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (u64)t.tv_sec * 1000000000ull + (u64)t.tv_nsec; }
void report(int id, u64 iters, u64 ns, u64 sum) { printf("B %d %llu %llu\n", id, iters, ns); (void)sum; }
int main(void) { run_benches(); return 0; }
