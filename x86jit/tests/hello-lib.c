/* X86-M4a test (MIT): dynamic PIE that needs libm4.so (found through LD_LIBRARY_PATH). */
#include <stdio.h>
int m4_add(int, int);
const char *m4_name(void);
int main(void) { int s = 0; for (int i = 1; i <= 1000; i++) s = m4_add(s, i); printf("%s: sum 1..1000 = %d\n", m4_name(), s); return 0; }
