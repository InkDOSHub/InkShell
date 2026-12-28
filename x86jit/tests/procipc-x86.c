// X86-WINE-PAGE: one line per Linux process/IPC feature that Wine's wineserver model uses (fork, exec, spawn, threads,
// unix sockets, SCM_RIGHTS, signals, shared memory, eventfd/epoll). Static x86-64 musl; MIT, own code.
//   procipc-x86            run every test in order (a hang stops the rest: prefer one test per run)
//   procipc-x86 NAME...    run only these tests
//   procipc-x86 list       print the test names
//   procipc-x86 callcost N  ns per call: getpid (x86jit answers it alone; X86-BRIDGE-SIG: getppid now asks the kernel) vs
//                          fcntl(0, F_GETFD) (goes to the kernel)
//   procipc-x86 sockcost N  ns per round trip (write 1 byte + read it): pipe, then AF_UNIX socketpair (send/recv)
//   procipc-x86 hold MB S  touch MB megabytes, print "HOLD ready", sleep S seconds (memory cost of a live process)
// Each test prints "T name OK detail" or "T name FAIL detail". Deterministic; no timing in the OK/FAIL words.
// Build: gcc -static -O1 -o procipc-x86 procipc-x86.c -lpthread   (Alpine x86-64, musl)
#define _GNU_SOURCE
#include <errno.h>
#include <stdarg.h>
#include <stddef.h>
#include <fcntl.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;
static const char *self;

static int res(const char *n, int ok, const char *fmt, ...) {
  char b[200] = "";
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(b, sizeof b, fmt, ap);
  va_end(ap);
  printf("T %s %s %s\n", n, ok ? "OK" : "FAIL", b);
  fflush(stdout);
  return ok;
}
#define FAILE(n, what) return res(n, 0, "%s: %s", what, strerror(errno))

// --- processes ---
static int t_fork(void) {
  pid_t p = fork();
  if (p < 0) FAILE("fork", "fork");
  if (p == 0) _exit(42);
  int st = 0;
  if (waitpid(p, &st, 0) != p) FAILE("fork", "waitpid");
  return res("fork", WIFEXITED(st) && WEXITSTATUS(st) == 42, "child exit %d", WEXITSTATUS(st));
}
static int t_execve(void) {
  pid_t p = fork();
  if (p < 0) FAILE("execve", "fork");
  if (p == 0) {
    char *av[] = {(char *)self, "child7", 0};
    execve(self, av, environ);
    _exit(99);
  }
  int st = 0;
  waitpid(p, &st, 0);
  return res("execve", WIFEXITED(st) && WEXITSTATUS(st) == 7, "fork+execve self, exit %d", WEXITSTATUS(st));
}
static int t_spawn(void) {
  pid_t p;
  char *av[] = {(char *)self, "child7", 0};
  int e = posix_spawn(&p, self, 0, 0, av, environ);
  if (e) return res("posix_spawn", 0, "posix_spawn: %s", strerror(e));
  int st = 0;
  waitpid(p, &st, 0);
  return res("posix_spawn", WIFEXITED(st) && WEXITSTATUS(st) == 7, "exit %d", WEXITSTATUS(st));
}
static int t_vfork(void) {
  pid_t p = vfork();
  if (p < 0) FAILE("vfork", "vfork");
  if (p == 0) {
    char *av[] = {(char *)self, "child7", 0};
    execve(self, av, environ);
    _exit(99);
  }
  int st = 0;
  waitpid(p, &st, 0);
  return res("vfork", WIFEXITED(st) && WEXITSTATUS(st) == 7, "vfork+execve, exit %d", WEXITSTATUS(st));
}
static int counter;
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static void *thr_add(void *a) {
  for (int i = 0; i < 10000; i++) {
    pthread_mutex_lock(&mu);
    counter++;
    pthread_mutex_unlock(&mu);
  }
  return a;
}
static int t_threads(void) {
  pthread_t t[8];
  for (int i = 0; i < 8; i++)
    if (pthread_create(&t[i], 0, thr_add, 0)) return res("threads", 0, "pthread_create %d", i);
  for (int i = 0; i < 8; i++) pthread_join(t[i], 0);
  return res("threads", counter == 80000, "8 threads x 10000 = %d", counter);
}
// --- unix sockets ---
static int t_sockpair(int type, const char *n) {
  int sv[2];
  if (socketpair(AF_UNIX, type, 0, sv)) FAILE(n, "socketpair");
  char b[16] = "";
  if (write(sv[0], "ping", 4) != 4) FAILE(n, "write");
  int r = read(sv[1], b, sizeof b);
  if (write(sv[1], "pong!", 5) != 5) FAILE(n, "write back");
  int r2 = read(sv[0], b + 4, 8);
  return res(n, r == 4 && r2 == 5 && !memcmp(b, "pingpong!", 9), "%d+%d bytes", r, r2);
}
static int t_stream(void) { return t_sockpair(SOCK_STREAM, "socketpair_stream"); }
static int t_dgram(void) { return t_sockpair(SOCK_DGRAM, "socketpair_dgram"); }
static int t_seqpacket(void) { return t_sockpair(SOCK_SEQPACKET, "socketpair_seqpacket"); }
static int t_bindpath(void) {
  const char *n = "unix_bind_connect";
  char path[64];
  snprintf(path, sizeof path, "/tmp/procipc-%d.sock", (int)getpid());
  unlink(path);
  int s = socket(AF_UNIX, SOCK_STREAM, 0);
  if (s < 0) FAILE(n, "socket");
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  strcpy(a.sun_path, path);
  if (bind(s, (void *)&a, sizeof a)) FAILE(n, "bind");
  if (listen(s, 4)) FAILE(n, "listen");
  pid_t p = fork();
  if (p < 0) FAILE(n, "fork");
  if (p == 0) {
    int c = socket(AF_UNIX, SOCK_STREAM, 0);
    if (connect(c, (void *)&a, sizeof a)) _exit(3);
    if (write(c, "hello", 5) != 5) _exit(4);
    _exit(0);
  }
  int c = accept(s, 0, 0);
  char b[8] = "";
  int r = c >= 0 ? read(c, b, 5) : -1;
  int st = 0;
  waitpid(p, &st, 0);
  unlink(path);
  return res(n, r == 5 && !memcmp(b, "hello", 5) && WIFEXITED(st) && !WEXITSTATUS(st),
             "server read %d from forked client (exit %d)", r, WEXITSTATUS(st));
}
static int t_abstract(void) {
  const char *n = "unix_abstract";
  int s = socket(AF_UNIX, SOCK_DGRAM, 0);
  if (s < 0) FAILE(n, "socket");
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  int l = snprintf(a.sun_path + 1, sizeof a.sun_path - 1, "procipc-%d", (int)getpid()) + 1;
  socklen_t al = offsetof(struct sockaddr_un, sun_path) + l;
  if (bind(s, (void *)&a, al)) FAILE(n, "bind");
  int c = socket(AF_UNIX, SOCK_DGRAM, 0);
  if (sendto(c, "abs", 3, 0, (void *)&a, al) != 3) FAILE(n, "sendto");
  char b[4] = "";
  int r = recv(s, b, 4, 0);
  return res(n, r == 3 && !memcmp(b, "abs", 3), "recv %d", r);
}
static int send_fd(int sock, int fd) {
  char c = 'F';
  struct iovec iov = {&c, 1};
  char cb[CMSG_SPACE(sizeof(int))];
  memset(cb, 0, sizeof cb);
  struct msghdr m = {.msg_iov = &iov, .msg_iovlen = 1, .msg_control = cb, .msg_controllen = sizeof cb};
  struct cmsghdr *h = CMSG_FIRSTHDR(&m);
  h->cmsg_level = SOL_SOCKET;
  h->cmsg_type = SCM_RIGHTS;
  h->cmsg_len = CMSG_LEN(sizeof(int));
  memcpy(CMSG_DATA(h), &fd, sizeof fd);
  return sendmsg(sock, &m, 0);
}
static int recv_fd(int sock) {
  char c;
  struct iovec iov = {&c, 1};
  char cb[CMSG_SPACE(sizeof(int))];
  struct msghdr m = {.msg_iov = &iov, .msg_iovlen = 1, .msg_control = cb, .msg_controllen = sizeof cb};
  if (recvmsg(sock, &m, 0) != 1) return -1;
  struct cmsghdr *h = CMSG_FIRSTHDR(&m);
  if (!h || h->cmsg_type != SCM_RIGHTS) return -2;
  int fd;
  memcpy(&fd, CMSG_DATA(h), sizeof fd);
  return fd;
}
static int t_scm_rights(void) {
  const char *n = "scm_rights";
  int sv[2], pp[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv)) FAILE(n, "socketpair");
  if (pipe(pp)) FAILE(n, "pipe");
  pid_t p = fork();
  if (p < 0) FAILE(n, "fork");
  if (p == 0) {
    // the child gets the pipe's write end over the socket and writes into it
    close(pp[1]);
    int fd = recv_fd(sv[1]);
    if (fd < 0) _exit(10 - fd);
    _exit(write(fd, "via-scm", 7) == 7 ? 0 : 5);
  }
  if (send_fd(sv[0], pp[1]) != 1) FAILE(n, "sendmsg");
  close(pp[1]);
  char b[8] = "";
  int r = read(pp[0], b, 7);
  int st = 0;
  waitpid(p, &st, 0);
  return res(n, r == 7 && !memcmp(b, "via-scm", 7) && WIFEXITED(st) && !WEXITSTATUS(st),
             "pipe fd passed to a forked child: read %d, child exit %d", r, WEXITSTATUS(st));
}
// X86-BRIDGE-UNIX: a thread that waits in accept and then in recv must not stop the program's other threads (x86jit
// runs threads as green threads in one Worker): main connects and sends only after the thread is already waiting
static int tw_s;
static volatile int tw_r = -9;
static char tw_b[8];
static void *tw_thr(void *x) {
  (void)x;
  int c = accept(tw_s, 0, 0);
  tw_r = c < 0 ? -2 : (int)recv(c, tw_b, sizeof tw_b, 0);
  if (c >= 0) close(c);
  return 0;
}
static int t_thread_wait(void) {
  const char *n = "unix_thread_wait";
  tw_s = socket(AF_UNIX, SOCK_STREAM, 0);
  if (tw_s < 0) FAILE(n, "socket");
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  int l = snprintf(a.sun_path + 1, sizeof a.sun_path - 1, "procipc-tw-%d", (int)getpid()) + 1;
  socklen_t al = offsetof(struct sockaddr_un, sun_path) + l;
  if (bind(tw_s, (void *)&a, al) || listen(tw_s, 1)) FAILE(n, "bind/listen");
  pthread_t t;
  if (pthread_create(&t, 0, tw_thr, 0)) return res(n, 0, "pthread_create");
  struct timespec ts = {0, 50000000};
  nanosleep(&ts, 0); // the thread is in accept now
  int c = socket(AF_UNIX, SOCK_STREAM, 0);
  if (c < 0 || connect(c, (void *)&a, al)) FAILE(n, "connect");
  nanosleep(&ts, 0); // and in recv now
  if (send(c, "late", 4, 0) != 4) FAILE(n, "send");
  pthread_join(t, 0);
  close(c);
  close(tw_s);
  return res(n, tw_r == 4 && !memcmp(tw_b, "late", 4), "thread accept+recv got %d", tw_r);
}
// X86-BRIDGE-UNIX: addresses and options: getsockname, recvfrom's sender address, getsockopt SO_TYPE, SO_SNDBUF round trip
static int t_sockopts(void) {
  const char *n = "unix_names_opts";
  int s = socket(AF_UNIX, SOCK_DGRAM, 0), c = socket(AF_UNIX, SOCK_DGRAM, 0);
  if (s < 0 || c < 0) FAILE(n, "socket");
  struct sockaddr_un a = {.sun_family = AF_UNIX}, b = {.sun_family = AF_UNIX}, g;
  int la = snprintf(a.sun_path + 1, sizeof a.sun_path - 1, "procipc-s-%d", (int)getpid()) + 1;
  int lb = snprintf(b.sun_path + 1, sizeof b.sun_path - 1, "procipc-c-%d", (int)getpid()) + 1;
  socklen_t al = offsetof(struct sockaddr_un, sun_path) + la, bl = offsetof(struct sockaddr_un, sun_path) + lb, gl;
  if (bind(s, (void *)&a, al) || bind(c, (void *)&b, bl)) FAILE(n, "bind");
  gl = sizeof g;
  int nm = !getsockname(s, (void *)&g, &gl) && gl == al && !memcmp(&g, &a, al);
  if (sendto(c, "who", 3, 0, (void *)&a, al) != 3) FAILE(n, "sendto");
  char x[4];
  gl = sizeof g;
  memset(&g, 0, sizeof g);
  int r = recvfrom(s, x, sizeof x, 0, (void *)&g, &gl);
  int from = r == 3 && gl == bl && !memcmp(&g, &b, bl);
  int ty = 0, sz = 65536, got = 0;
  socklen_t ol = sizeof ty;
  getsockopt(s, SOL_SOCKET, SO_TYPE, &ty, &ol);
  setsockopt(s, SOL_SOCKET, SO_SNDBUF, &sz, sizeof sz);
  ol = sizeof got;
  getsockopt(s, SOL_SOCKET, SO_SNDBUF, &got, &ol);
  close(s);
  close(c);
  return res(n, nm && from && ty == SOCK_DGRAM && got >= sz, "getsockname %d, recvfrom sender %d, SO_TYPE %d, SO_SNDBUF %d",
             nm, from, ty, got);
}
// --- signals ---
static volatile sig_atomic_t got, gotTid;
static void h_usr1(int s, siginfo_t *i, void *u) {
  (void)i, (void)u;
  got = s;
  gotTid = syscall(SYS_gettid);
}
static int t_kill(void) {
  struct sigaction sa = {.sa_sigaction = h_usr1, .sa_flags = SA_SIGINFO};
  if (sigaction(SIGUSR1, &sa, 0)) FAILE("kill_handler", "sigaction");
  got = 0;
  kill(getpid(), SIGUSR1);
  return res("kill_handler", got == SIGUSR1, "handler got %d", (int)got);
}
static volatile sig_atomic_t chld;
static void h_chld(int s) { chld = s; }
static int t_sigchld(void) {
  struct sigaction sa = {.sa_handler = h_chld};
  sigaction(SIGCHLD, &sa, 0);
  chld = 0;
  pid_t p = fork();
  if (p < 0) FAILE("sigchld", "fork");
  if (p == 0) _exit(0);
  for (int i = 0; i < 200 && !chld; i++) usleep(10000);
  int st;
  waitpid(p, &st, 0);
  return res("sigchld", chld == SIGCHLD, "handler got %d", (int)chld);
}
static int t_kill_child(void) {
  pid_t p = fork();
  if (p < 0) FAILE("kill_child", "fork");
  if (p == 0) {
    for (;;) pause();
  }
  usleep(100000);
  kill(p, SIGTERM);
  int st = 0;
  waitpid(p, &st, 0);
  return res("kill_child", WIFSIGNALED(st) && WTERMSIG(st) == SIGTERM, "child ended by signal %d", WTERMSIG(st));
}
static volatile int thrTid, thrStop;
static void *thr_wait(void *a) {
  thrTid = syscall(SYS_gettid);
  while (!got && !thrStop) usleep(1000);
  return a;
}
static int t_tgkill(void) {
  struct sigaction sa = {.sa_sigaction = h_usr1, .sa_flags = SA_SIGINFO};
  sigaction(SIGUSR1, &sa, 0);
  got = gotTid = 0;
  pthread_t t;
  if (pthread_create(&t, 0, thr_wait, 0)) return res("tgkill_thread", 0, "pthread_create");
  while (!thrTid) usleep(1000);
  int e = pthread_kill(t, SIGUSR1); // tgkill(getpid(), tid, SIGUSR1)
  for (int i = 0; i < 300 && !got; i++) usleep(10000);
  thrStop = 1;
  pthread_join(t, 0);
  return res("tgkill_thread", !e && got == SIGUSR1 && gotTid == thrTid, "pthread_kill=%d handler ran in target thread: %s", e,
             gotTid == thrTid ? "yes" : "no");
}
// X86-BRIDGE-SIG: the real pid, default actions, masks, async delivery, EINTR / SA_RESTART, siginfo, sigtimedwait
static int t_pid(void) {
  char b[32] = "";
  readlink("/proc/self", b, sizeof b - 1); // the kernel's own pid for this process
  int me = getpid(), k[2];
  if (pipe(k)) FAILE("pid_real", "pipe");
  pid_t p = fork();
  if (p < 0) FAILE("pid_real", "fork");
  if (p == 0) {
    char c[32] = "";
    readlink("/proc/self", c, sizeof c - 1);
    int v[2] = {getppid(), getpid() == atoi(c)};
    write(k[1], v, sizeof v);
    _exit(0);
  }
  int v[2] = {0, 0}, st;
  read(k[0], v, sizeof v);
  waitpid(p, &st, 0);
  return res("pid_real", me == atoi(b) && v[0] == me && v[1], "getpid %d /proc/self %s; child: getppid %d, getpid = /proc/self %s", me,
             b, v[0], v[1] ? "yes" : "no");
}
static int t_default(void) {
  int st1 = 0, st2 = 0;
  pid_t p = fork();
  if (p == 0) {
    kill(getpid(), SIGUSR1); // no handler: the default action ends the process
    _exit(0);
  }
  waitpid(p, &st1, 0);
  p = fork();
  if (p == 0) {
    raise(SIGUSR2); // musl: tkill(own tid)
    _exit(0);
  }
  waitpid(p, &st2, 0);
  return res("default_action", WIFSIGNALED(st1) && WTERMSIG(st1) == SIGUSR1 && WIFSIGNALED(st2) && WTERMSIG(st2) == SIGUSR2,
             "kill self: signal %d, raise: signal %d", WIFSIGNALED(st1) ? WTERMSIG(st1) : -1, WIFSIGNALED(st2) ? WTERMSIG(st2) : -1);
}
static int t_mask(void) {
  struct sigaction sa = {.sa_sigaction = h_usr1, .sa_flags = SA_SIGINFO};
  sigaction(SIGUSR1, &sa, 0);
  sigset_t s, pend;
  sigemptyset(&s);
  sigaddset(&s, SIGUSR1);
  sigprocmask(SIG_BLOCK, &s, 0);
  got = 0;
  kill(getpid(), SIGUSR1);
  int held = got == 0;
  sigpending(&pend);
  int isp = sigismember(&pend, SIGUSR1);
  sigprocmask(SIG_UNBLOCK, &s, 0);
  int ran = got == SIGUSR1; // delivered before sigprocmask returned
  return res("sigmask_pending", held && isp && ran, "held while blocked %s, sigpending %d, ran at unblock %s", held ? "yes" : "no",
             isp, ran ? "yes" : "no");
}
static volatile sig_atomic_t alrm;
static void h_alrm(int s) { alrm = s; }
static int t_async(void) {
  struct sigaction sa = {.sa_handler = h_alrm};
  sigaction(SIGALRM, &sa, 0);
  alrm = 0;
  alarm(1);
  volatile unsigned long i = 0; // no system call in the loop: only a delivery while computing stops it
  while (!alrm && i < (1ul << 40)) i++;
  return res("async_compute", alrm == SIGALRM, "SIGALRM (alarm 1 s) ran its handler inside a loop without system calls: %s",
             alrm == SIGALRM ? "yes" : "no");
}
static int t_eintr(void) {
  struct sigaction sa = {.sa_handler = h_alrm}; // no SA_RESTART
  sigaction(SIGALRM, &sa, 0);
  int k[2];
  if (pipe(k)) FAILE("eintr_read", "pipe");
  alrm = 0;
  alarm(1);
  char c;
  errno = 0;
  ssize_t n = read(k[0], &c, 1); // nobody writes
  int e = errno;
  close(k[0]), close(k[1]);
  return res("eintr_read", n == -1 && e == EINTR && alrm == SIGALRM, "read = %d errno %d (EINTR %d), handler %s", (int)n, e, EINTR,
             alrm ? "ran" : "no");
}
static int t_restart(void) {
  struct sigaction sa = {.sa_handler = h_alrm, .sa_flags = SA_RESTART};
  sigaction(SIGALRM, &sa, 0);
  int k[2];
  if (pipe(k)) FAILE("sa_restart_read", "pipe");
  pid_t p = fork();
  if (p == 0) {
    usleep(2000000);
    write(k[1], "x", 1);
    _exit(0);
  }
  alrm = 0;
  alarm(1);
  char c = 0;
  ssize_t n = read(k[0], &c, 1); // the handler runs at 1 s, the read goes on until the byte at 2 s
  int st;
  waitpid(p, &st, 0);
  close(k[0]), close(k[1]);
  return res("sa_restart_read", n == 1 && c == 'x' && alrm == SIGALRM, "read = %d '%c', handler %s", (int)n, c ? c : '?',
             alrm ? "ran" : "no");
}
static volatile int ci_pid, ci_code, ci_status;
static void h_chldi(int s, siginfo_t *i, void *u) {
  (void)s, (void)u;
  ci_pid = i->si_pid, ci_code = i->si_code, ci_status = i->si_status;
}
static int t_chldinfo(void) {
  struct sigaction sa = {.sa_sigaction = h_chldi, .sa_flags = SA_SIGINFO};
  sigaction(SIGCHLD, &sa, 0);
  ci_pid = 0;
  pid_t p = fork();
  if (p == 0) _exit(5);
  for (int i = 0; i < 300 && !ci_pid; i++) usleep(10000);
  int st;
  waitpid(p, &st, 0);
  signal(SIGCHLD, SIG_DFL);
  return res("sigchld_siginfo", ci_pid == p && ci_code == CLD_EXITED && ci_status == 5, "si_pid %s, si_code %d, si_status %d",
             ci_pid == p ? "= child" : "wrong", ci_code, ci_status);
}
static int t_timedwait(void) {
  sigset_t s;
  sigemptyset(&s);
  sigaddset(&s, SIGUSR2);
  sigprocmask(SIG_BLOCK, &s, 0);
  struct timespec ts = {0, 200000000};
  siginfo_t in;
  int none = sigtimedwait(&s, &in, &ts), e = errno; // nothing pending: EAGAIN after 200 ms
  kill(getpid(), SIGUSR2);
  ts.tv_sec = 5;
  int r = sigtimedwait(&s, &in, &ts);
  sigprocmask(SIG_UNBLOCK, &s, 0);
  return res("sigtimedwait", none == -1 && e == EAGAIN && r == SIGUSR2 && in.si_pid == getpid(),
             "empty: %d errno %d; after kill: %d, si_pid %s", none, e, r, in.si_pid == getpid() ? "= self" : "wrong");
}
static sigjmp_buf jb;
static void h_segv(int s) { siglongjmp(jb, s); }
static int t_segv(void) {
  struct sigaction sa = {.sa_handler = h_segv};
  sigaction(SIGSEGV, &sa, 0);
  volatile char *pg = mmap(0, 4096, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (pg == MAP_FAILED) FAILE("sigsegv_handler", "mmap");
  int s = sigsetjmp(jb, 1);
  if (!s) {
    pg[0] = 1;
    return res("sigsegv_handler", 0, "write to PROT_NONE did not fault");
  }
  return res("sigsegv_handler", s == SIGSEGV, "fault caught as signal %d", s);
}
// --- shared memory ---
static int t_shared_anon(void) {
  volatile int *p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) FAILE("mapshared_anon_fork", "mmap");
  *p = 1;
  pid_t c = fork();
  if (c < 0) FAILE("mapshared_anon_fork", "fork");
  if (c == 0) {
    *p = 1234;
    _exit(0);
  }
  int st;
  waitpid(c, &st, 0);
  return res("mapshared_anon_fork", *p == 1234, "parent sees %d after child wrote 1234", *p);
}
static int t_memfd(void) {
  const char *n = "memfd_two_maps";
  int fd = memfd_create("procipc", 0);
  if (fd < 0) FAILE(n, "memfd_create");
  if (ftruncate(fd, 4096)) FAILE(n, "ftruncate");
  volatile int *a = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  volatile int *b = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (a == MAP_FAILED || b == MAP_FAILED) FAILE(n, "mmap");
  a[1] = 77;
  int v = 0;
  pread(fd, &v, 4, 4);
  return res(n, b[1] == 77 && v == 77, "second map sees %d, pread sees %d", b[1], v);
}
static int t_memfd_scm(void) {
  // Wine's shape: one process makes a memfd and passes it over a unix socket; the other maps it MAP_SHARED and writes
  const char *n = "memfd_scm_shared";
  int sv[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv)) FAILE(n, "socketpair");
  int fd = memfd_create("procipc2", 0);
  if (fd < 0) FAILE(n, "memfd_create");
  if (ftruncate(fd, 4096)) FAILE(n, "ftruncate");
  volatile int *a = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (a == MAP_FAILED) FAILE(n, "mmap");
  pid_t c = fork();
  if (c < 0) FAILE(n, "fork");
  if (c == 0) {
    int f = recv_fd(sv[1]);
    if (f < 0) _exit(10 - f);
    volatile int *m = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, f, 0);
    if (m == MAP_FAILED) _exit(5);
    m[2] = 4321;
    _exit(0);
  }
  if (send_fd(sv[0], fd) != 1) FAILE(n, "sendmsg");
  int st;
  waitpid(c, &st, 0);
  return res(n, a[2] == 4321, "parent map sees %d (child exit %d)", a[2], WEXITSTATUS(st));
}
static int t_shm_open(void) {
  const char *n = "shm_open";
  char nm[32];
  snprintf(nm, sizeof nm, "/procipc-%d", (int)getpid());
  shm_unlink(nm); // a name an earlier run left (x86jit's getpid is always 1000; a failed run returns before its unlink)
  int fd = shm_open(nm, O_RDWR | O_CREAT | O_EXCL, 0600);
  if (fd < 0) FAILE(n, "shm_open");
  ftruncate(fd, 4096);
  volatile int *a = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (a == MAP_FAILED) {
    int e = errno;
    shm_unlink(nm);
    errno = e;
    FAILE(n, "mmap");
  }
  a[0] = 0;
  pid_t c = fork();
  if (c == 0) {
    int f = shm_open(nm, O_RDWR, 0);
    volatile int *m = f < 0 ? MAP_FAILED : mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, f, 0);
    if (m == MAP_FAILED) _exit(5);
    m[0] = 555;
    _exit(0);
  }
  int st;
  waitpid(c, &st, 0);
  shm_unlink(nm);
  return res(n, a[0] == 555, "parent sees %d", a[0]);
}
// --- wait objects ---
static int t_eventfd_epoll(void) {
  const char *n = "eventfd_epoll";
  int e = eventfd(0, EFD_CLOEXEC);
  if (e < 0) FAILE(n, "eventfd");
  int ep = epoll_create1(EPOLL_CLOEXEC);
  if (ep < 0) FAILE(n, "epoll_create1");
  struct epoll_event ev = {.events = EPOLLIN, .data.u32 = 9};
  if (epoll_ctl(ep, EPOLL_CTL_ADD, e, &ev)) FAILE(n, "epoll_ctl");
  int r0 = epoll_wait(ep, &ev, 1, 0);
  uint64_t one = 3;
  write(e, &one, 8);
  int r1 = epoll_wait(ep, &ev, 1, 1000);
  uint64_t v = 0;
  read(e, &v, 8);
  return res(n, r0 == 0 && r1 == 1 && ev.data.u32 == 9 && v == 3, "empty %d, ready %d, value %d", r0, r1, (int)v);
}
static int t_fixed_map(void) {
  // Wine maps KUSER_SHARED_DATA at a fixed low address and reserves below 8 GB with PROT_NONE
  const char *n = "fixed_maps";
  void *k = mmap((void *)0x7ffe0000, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE, -1, 0);
  void *r = mmap((void *)0x100000000, 1ul << 30, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE | MAP_FIXED_NOREPLACE,
                 -1, 0);
  return res(n, k == (void *)0x7ffe0000 && r == (void *)0x100000000, "0x7ffe0000 -> %p, 1 GB reserve at 4 GB -> %p", k, r);
}
static int t_memfd_private(void) {
  // Wine's read-only views are MAP_PRIVATE (ntdll map_file_into_view): a client's view of wineserver's session memory
  // must see what the server writes later through its MAP_SHARED map; a page the viewer writes becomes its own
  const char *n = "memfd_private_view";
  int fd = memfd_create("procipc3", 0), ready[2], go[2], done[2];
  if (fd < 0) FAILE(n, "memfd_create");
  if (ftruncate(fd, 8192)) FAILE(n, "ftruncate");
  volatile int *a = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (a == MAP_FAILED) FAILE(n, "mmap");
  if (pipe(ready) || pipe(go) || pipe(done)) FAILE(n, "pipe");
  char b = 0;
  pid_t c = fork();
  if (c < 0) FAILE(n, "fork");
  if (c == 0) {
    volatile int *v = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
    if (v == MAP_FAILED) _exit(9);
    write(ready[1], &b, 1);
    read(go[0], &b, 1); // the server wrote 11 and 22
    int seen = v[0] == 11 && v[1024] == 22;
    v[0] = 99; // this page is the viewer's own now
    write(ready[1], &b, 1);
    read(go[0], &b, 1); // the server wrote 33 and 44
    _exit(seen && v[0] == 99 && v[1024] == 44 ? 0 : 1 + (v[0] == 99) + 2 * (v[1024] == 44) + 4 * seen);
  }
  read(ready[0], &b, 1);
  a[0] = 11;
  a[1024] = 22;
  write(go[1], &b, 1);
  read(ready[0], &b, 1);
  int mine = a[0];
  a[0] = 33;
  a[1024] = 44;
  write(go[1], &b, 1);
  int st;
  waitpid(c, &st, 0);
  return res(n, mine == 11 && WIFEXITED(st) && !WEXITSTATUS(st),
             "viewer saw later writes, its own write stayed its own: exit %d, server page after %d",
             WIFEXITED(st) ? WEXITSTATUS(st) : -1, mine);
}

static struct {
  const char *name;
  int (*fn)(void);
} T[] = {
  {"fork", t_fork},
  {"execve", t_execve},
  {"posix_spawn", t_spawn},
  {"vfork", t_vfork},
  {"threads", t_threads},
  {"socketpair_stream", t_stream},
  {"socketpair_dgram", t_dgram},
  {"socketpair_seqpacket", t_seqpacket},
  {"unix_bind_connect", t_bindpath},
  {"unix_abstract", t_abstract},
  {"scm_rights", t_scm_rights},
  {"unix_thread_wait", t_thread_wait},
  {"unix_names_opts", t_sockopts},
  {"kill_handler", t_kill},
  {"sigchld", t_sigchld},
  {"kill_child", t_kill_child},
  {"tgkill_thread", t_tgkill},
  {"pid_real", t_pid},
  {"default_action", t_default},
  {"sigmask_pending", t_mask},
  {"async_compute", t_async},
  {"eintr_read", t_eintr},
  {"sa_restart_read", t_restart},
  {"sigchld_siginfo", t_chldinfo},
  {"sigtimedwait", t_timedwait},
  {"sigsegv_handler", t_segv},
  {"mapshared_anon_fork", t_shared_anon},
  {"memfd_two_maps", t_memfd},
  {"memfd_scm_shared", t_memfd_scm},
  {"shm_open", t_shm_open},
  {"eventfd_epoll", t_eventfd_epoll},
  {"fixed_maps", t_fixed_map},
  {"memfd_private_view", t_memfd_private},
};
#define NT (int)(sizeof T / sizeof T[0])

int main(int argc, char **argv) {
  self = argv[0];
  if (argc > 1 && !strcmp(argv[1], "child7")) return 7;
  if (argc > 3 && !strcmp(argv[1], "hold")) {
    size_t n = (size_t)atoi(argv[2]) << 20;
    char *m = malloc(n);
    for (size_t i = 0; m && i < n; i += 4096) m[i] = 1;
    printf("HOLD %s\n", m ? "ready" : "ENOMEM");
    fflush(stdout);
    sleep(atoi(argv[3]));
    return 0;
  }
  if (argc > 2 && !strcmp(argv[1], "callcost")) {
    int n = atoi(argv[2]);
    struct timespec a, b, c;
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (int i = 0; i < n; i++) syscall(SYS_getpid);
    clock_gettime(CLOCK_MONOTONIC, &b);
    for (int i = 0; i < n; i++) fcntl(0, F_GETFD);
    clock_gettime(CLOCK_MONOTONIC, &c);
    double l = (b.tv_sec - a.tv_sec) * 1e9 + (b.tv_nsec - a.tv_nsec), k = (c.tv_sec - b.tv_sec) * 1e9 + (c.tv_nsec - b.tv_nsec);
    printf("CALLCOST n=%d getpid %.0f ns fcntl %.0f ns\n", n, l / n, k / n);
    return 0;
  }
  if (argc > 2 && !strcmp(argv[1], "sockcost")) {
    // X86-BRIDGE-UNIX: one round trip = write 1 byte + read it back, on a pipe and on an AF_UNIX stream socketpair
    int n = atoi(argv[2]), pp[2], sv[2];
    char c = 'x';
    if (pipe(pp)) return 1;
    struct timespec a, b, d;
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (int i = 0; i < n; i++)
      if (write(pp[1], &c, 1) != 1 || read(pp[0], &c, 1) != 1) return 2;
    clock_gettime(CLOCK_MONOTONIC, &b);
    int ok = !socketpair(AF_UNIX, SOCK_STREAM, 0, sv); // socket = -1: no socketpair (the bridge before X86-BRIDGE-UNIX)
    for (int i = 0; ok && i < n; i++)
      if (send(sv[0], &c, 1, 0) != 1 || recv(sv[1], &c, 1, 0) != 1) return 3;
    clock_gettime(CLOCK_MONOTONIC, &d);
    double l = (b.tv_sec - a.tv_sec) * 1e9 + (b.tv_nsec - a.tv_nsec), k = (d.tv_sec - b.tv_sec) * 1e9 + (d.tv_nsec - b.tv_nsec);
    printf("SOCKCOST n=%d pipe %.0f ns socket %.0f ns\n", n, l / n, ok ? k / n : -1.0);
    return 0;
  }
  if (argc > 1 && !strcmp(argv[1], "list")) {
    for (int i = 0; i < NT; i++) printf("%s\n", T[i].name);
    return 0;
  }
  int ok = 0, n = 0;
  for (int i = 0; i < NT; i++) {
    int want = argc < 2;
    for (int j = 1; j < argc; j++) want |= !strcmp(argv[j], T[i].name);
    if (!want) continue;
    n++;
    ok += T[i].fn() ? 1 : 0;
  }
  printf("=== SUMMARY ===\nRESULT %s %d/%d\n", ok == n ? "OK" : "FAIL", ok, n);
  return ok == n ? 0 : 1;
}
