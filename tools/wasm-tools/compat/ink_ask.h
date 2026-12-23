/* compat.c's side of the host channel, for the other files of libcompat.a (see "Processes" in compat.c) */
#include <stddef.h>
typedef struct { char *b; size_t n, cap; int bad; } ink_buf;
void ink_puts(ink_buf *o, const char *s);
void ink_str(ink_buf *o, const char *s); /* a JSON string */
long ink_num(const char *answer, const char *key, long def);
int ink_ask(ink_buf *q, char *answer, size_t cap); /* 0, or -1 with errno; the answer is there in both cases once the host gave one */
