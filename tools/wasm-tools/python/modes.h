
/* PY-MODES (item LOST-MODES): these are in InkShell's compat/modes.c; the headers of wasi-libc leave them out. Added to Include/pyport.h */
#ifdef __wasi__
#include <sys/types.h>
#include <sys/stat.h>
#include <unistd.h>
mode_t umask(mode_t);
int chown(const char *, uid_t, gid_t);
int lchown(const char *, uid_t, gid_t);
int fchown(int, uid_t, gid_t);
int fchownat(int, const char *, uid_t, gid_t, int);
uid_t getuid(void);
uid_t geteuid(void);
gid_t getgid(void);
gid_t getegid(void);
#endif
