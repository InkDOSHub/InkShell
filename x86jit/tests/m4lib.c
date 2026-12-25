/* X86-M4a test library (MIT): a shared object the dynamic loader must open and mmap through the stub. */
static int calls;
int m4_add(int a, int b) { calls++; return a + b; }
const char *m4_name(void) { return calls ? "libm4.so" : "unused"; }
