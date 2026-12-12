/* Force-included (-include) for dash on WASI (item SH-WASM, measure): the signal interface wasi-libc hides
   (only signal()/raise() exist), job-control calls, and wait3. Processes go through the host channel (compat.c). MIT, InkShell. */
#ifndef INK_DASH_H
#define INK_DASH_H
#include <signal.h>
#include <sys/types.h>
#include <fcntl.h>
#ifndef SA_RESTART
struct sigaction { void (*sa_handler)(int); unsigned long sa_flags; sigset_t sa_mask; };
#define SA_RESTART 0x10000000
#define SIG_BLOCK 0
#define SIG_UNBLOCK 1
#define SIG_SETMASK 2
#endif
#ifndef SIGTSTP
#define SIGTSTP 20
#endif
#ifndef SIGTTIN
#define SIGTTIN 21
#endif
#ifndef SIGTTOU
#define SIGTTOU 22
#endif
#ifndef SIGCONT
#define SIGCONT 18
#endif
#ifndef SIGSTOP
#define SIGSTOP 19
#endif
#ifndef SIGKILL
#define SIGKILL 9
#endif
#ifndef SIGCHLD
#define SIGCHLD 17
#endif
#ifndef SIGPIPE
#define SIGPIPE 13
#endif
#ifndef F_DUPFD
#define F_DUPFD 0
#endif
#ifndef F_DUPFD_CLOEXEC
#define F_DUPFD_CLOEXEC 1030
#endif
int sigaction(int, const struct sigaction *, struct sigaction *);
int sigemptyset(sigset_t *);
int sigfillset(sigset_t *);
int sigaddset(sigset_t *, int);
int sigdelset(sigset_t *, int);
int sigismember(const sigset_t *, int);
int sigprocmask(int, const sigset_t *, sigset_t *);
int sigsuspend(const sigset_t *);
int kill(pid_t, int);
int pipe(int[2]);
int dup(int);
int dup2(int, int);
int execve(const char *, char *const[], char *const[]);
pid_t vfork(void);
pid_t getpgrp(void);
int setpgid(pid_t, pid_t);
pid_t tcgetpgrp(int);
int tcsetpgrp(int, pid_t);
struct rusage;
pid_t wait3(int *, int, struct rusage *);
pid_t ink_dash_spawn(char **argv, char **envp); /* ink_dash.c: start argv; its stdin/stdout/stderr = this shell's 0/1/2 now */
pid_t ink_dash_spawn_io(const char *path, char **argv, char **envp, const int io[3]); /* BASH-WASM: io[i] fd, -1 inherit, -2 /dev/null */
pid_t ink_dash_wait(pid_t, int *, int nohang);
pid_t ink_dash_pid(void); /* BASH-WASM: this program's guest process (0 = unknown) */ /* BASH-WASM: one wait through the host (-1 = any child) */
pid_t ink_dash_waitpid(pid_t, int *); /* blocking wait for one pid, also one that wait3 already took */
extern char ink_dash_msg[160]; /* the host's words for the last failed request */
extern int ink_pipemode; /* eval.c: a pipeline element is running; jobs.c starts its program without waiting */
extern pid_t ink_lastpid;
int ink_fcntl(int, int, ...);
struct job;
union node;
int ink_forkshell(struct job *, union node *, int, int); /* ink_sub.c (SH-WASM2b): a sub-shell = a new dash with the text */
void ink_dash_subinit(void); /* ink_sub.c: in that new dash, take the parent's state first */
int ink_heretmp(const char *, size_t); /* ink_sub.c: big here-document in a deleted temp file */
const char *ink_prompt(const char *); /* ink_sub.c (SH-WASM2c): bash/ash escapes of PS1 written out */
#define fcntl ink_fcntl /* F_DUPFD over the host channel (dash savefd) */
#endif
