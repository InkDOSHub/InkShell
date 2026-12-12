/* bash on WASI (item BASH-WASM): what wasi-libc and compat.c lack for bash. MIT, InkShell. */
#include <stddef.h>
#include <sys/types.h>
unsigned alarm(unsigned s) { (void)s; return 0; }           /* no SIGALRM: read -t / TMOUT use select timeouts instead */
int setuid(uid_t u) { (void)u; return 0; }                   /* one user (compat.c: getuid() = 0) */
int setgid(gid_t g) { (void)g; return 0; }
char *ttyname(int fd) { (void)fd; return NULL; }
/* $$ and $BASHPID: the guest process of this program (host channel, once), not wasi-libc's 42 */
extern pid_t ink_dash_pid(void);
pid_t getpid(void) { static pid_t p; if (!p) { p = ink_dash_pid(); if (p <= 0) p = 42; } return p; }
