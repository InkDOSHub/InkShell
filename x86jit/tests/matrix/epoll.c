// x86-matrix: pipe/pipe2, eventfd/eventfd2 and epoll as steamcmd's completion port uses them (an epoll set with an
// eventfd that another thread writes while one thread sleeps in epoll_wait). Every line is a result or an errno, so the
// output is the same on any machine; it is compared with the native run.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <time.h>
#include <unistd.h>

#define R(x) report(#x, (long)(x))
static void report(const char *what, long r) {
  if (r < 0) printf("%s = -1 %s\n", what, strerrorname_np(errno));
  else printf("%s = %ld\n", what, r);
}
static double ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}
static void nap(int n) {
  struct timespec t = {0, n * 1000000L};
  nanosleep(&t, 0);
}
// one epoll_wait: how many, and each event as data:mask (IN/OUT/ERR/HUP only)
static void wait1(const char *what, int ep, int timeout) {
  struct epoll_event ev[8];
  int n = epoll_wait(ep, ev, 8, timeout);
  printf("%s: %d", what, n);
  if (n < 0) printf(" %s", strerrorname_np(errno));
  for (int i = 0; i < n; i++)
    printf(" %d:%s%s%s%s", (int)ev[i].data.u64, ev[i].events & EPOLLIN ? "I" : "", ev[i].events & EPOLLOUT ? "O" : "",
           ev[i].events & EPOLLERR ? "E" : "", ev[i].events & EPOLLHUP ? "H" : "");
  printf("\n");
}
static int ctl(int ep, int op, int fd, unsigned events, int data) {
  struct epoll_event e = {.events = events, .data.u64 = data};
  return epoll_ctl(ep, op, fd, &e);
}

static void pipes(void) {
  int p[2], q[2];
  char b[16] = {0};
  R(pipe(p));
  R(write(p[1], "hello", 5));
  R(read(p[0], b, sizeof b));
  printf("read back: %s\n", b);
  R(write(p[1], "ab", 2));
  R(read(p[0], b, 1)); // a short read leaves the rest
  R(read(p[0], b, 8));
  R(close(p[1]));
  R(read(p[0], b, 8)); // no writers: EOF
  R(pipe(q));
  R(close(q[0]));
  R(write(q[1], "x", 1)); // no readers: EPIPE (SIGPIPE ignored)
  R(close(q[1]));
  R(close(p[0]));
  R(pipe2(p, O_NONBLOCK | O_CLOEXEC));
  R(read(p[0], b, 8)); // empty, nonblocking
  R(fcntl(p[0], F_GETFL) & O_NONBLOCK);
  R(fcntl(p[0], F_GETFD));
  R(fcntl(p[0], F_SETFL, 0));
  R(fcntl(p[0], F_GETFL) & O_NONBLOCK);
  R(close(p[0]));
  R(close(p[1]));
  R(pipe(p));
  R(fcntl(p[0], F_SETFL, O_NONBLOCK));
  R(read(p[0], b, 8));
  R(read(p[1], b, 8)); // the write end is not readable
  R(write(p[0], "x", 1)); // nor the read end writable
  R(close(p[0]));
  R(close(p[1]));
  R(pipe2(p, 0x40)); // a flag pipe2 does not take
}

static void eventfds(void) {
  uint64_t v = 0;
  int e = eventfd(3, 0);
  R(e >= 0);
  R(read(e, &v, 8));
  printf("count %llu\n", (unsigned long long)v);
  v = 2;
  R(write(e, &v, 8));
  v = 5;
  R(write(e, &v, 8));
  R(read(e, &v, 8));
  printf("count %llu\n", (unsigned long long)v);
  R(read(e, &v, 4)); // shorter than 8 bytes
  v = ~0ULL;
  R(write(e, &v, 8)); // 2^64-1 is not a value
  R(close(e));
  e = eventfd(0, EFD_NONBLOCK);
  R(read(e, &v, 8)); // zero, nonblocking
  R(fcntl(e, F_GETFL) & O_NONBLOCK);
  R(close(e));
  e = eventfd(2, EFD_SEMAPHORE | EFD_NONBLOCK | EFD_CLOEXEC);
  R(read(e, &v, 8));
  printf("semaphore %llu\n", (unsigned long long)v);
  R(read(e, &v, 8));
  printf("semaphore %llu\n", (unsigned long long)v);
  R(read(e, &v, 8));
  R(fcntl(e, F_GETFD));
  R(close(e));
  R(eventfd(0, 0x10)); // a flag eventfd2 does not take
}

static void epolls(void) {
  int p[2], ep = epoll_create1(0), ep2;
  char b[16];
  R(ep >= 0);
  R(epoll_create(0)); // size must be > 0
  R(ep2 = epoll_create(1));
  R(close(ep2));
  R(epoll_create1(0x10)); // only EPOLL_CLOEXEC
  R(pipe(p));
  R(ctl(ep, EPOLL_CTL_ADD, p[0], EPOLLIN, 11));
  R(ctl(ep, EPOLL_CTL_ADD, p[0], EPOLLIN, 11)); // twice
  R(ctl(ep, EPOLL_CTL_MOD, p[1], EPOLLIN, 0)); // not in the set
  R(ctl(ep, EPOLL_CTL_DEL, p[1], 0, 0));
  R(ctl(ep, EPOLL_CTL_ADD, 77, EPOLLIN, 0)); // not open
  R(ctl(ep, EPOLL_CTL_ADD, ep, EPOLLIN, 0)); // itself
  R(ctl(ep, 9, p[0], EPOLLIN, 0)); // no such op
  R(ctl(77, EPOLL_CTL_ADD, p[0], EPOLLIN, 0));
  R(ctl(p[0], EPOLL_CTL_ADD, p[1], EPOLLIN, 0)); // not an epoll fd
  wait1("empty, timeout 0", ep, 0);
  double t0 = ms();
  wait1("empty, timeout 50 ms", ep, 50);
  printf("waited >= 40 ms: %s\n", ms() - t0 >= 40 ? "yes" : "no");
  struct epoll_event ev;
  R(epoll_wait(ep, &ev, 0, 0)); // maxevents must be > 0
  R(epoll_wait(p[0], &ev, 1, 0)); // not an epoll fd
  R(write(p[1], "abc", 3));
  wait1("level", ep, 0);
  wait1("level again", ep, 0); // still unread: reported again
  R(ctl(ep, EPOLL_CTL_MOD, p[0], EPOLLIN | EPOLLET, 12));
  wait1("edge", ep, 0);
  wait1("edge again", ep, 0); // no new data since
  R(write(p[1], "d", 1));
  wait1("edge, new data", ep, 0);
  R(ctl(ep, EPOLL_CTL_MOD, p[0], EPOLLIN | EPOLLONESHOT, 13));
  wait1("oneshot", ep, 0);
  wait1("oneshot again", ep, 0); // disarmed
  R(ctl(ep, EPOLL_CTL_MOD, p[0], EPOLLIN, 14));
  wait1("re-armed", ep, 0);
  R(ctl(ep, EPOLL_CTL_ADD, p[1], EPOLLOUT, 21));
  wait1("in + out", ep, 0);
  R(read(p[0], b, sizeof b));
  wait1("drained", ep, 0);
  R(close(p[1])); // closing drops it from the set; the read end sees HUP
  wait1("writer closed", ep, 0);
  R(close(p[0]));
  wait1("all closed", ep, 0);
  R(pipe(p));
  R(ctl(ep, EPOLL_CTL_ADD, p[1], EPOLLOUT, 31));
  R(close(p[0]));
  wait1("no reader", ep, 0); // OUT + ERR
  R(ctl(ep, EPOLL_CTL_DEL, p[1], 0, 0));
  R(close(p[1]));
  uint64_t v = 1;
  int e = eventfd(0, EFD_NONBLOCK);
  R(ctl(ep, EPOLL_CTL_ADD, e, EPOLLIN | EPOLLOUT, 41));
  wait1("eventfd 0", ep, 0);
  R(write(e, &v, 8));
  wait1("eventfd 1", ep, 0);
  sigset_t none;
  sigemptyset(&none);
  struct epoll_event evs[4];
  R(epoll_pwait(ep, evs, 4, 0, &none));
  R(epoll_pwait(ep, evs, 4, 0, 0));
  R(close(e));
  R(close(ep));
}

// steamcmd's pattern: one thread sleeps in epoll_wait(-1) on an eventfd, another posts to it
static int post_fd, pipe_w;
static void *poster(void *arg) {
  uint64_t v = 1;
  (void)arg;
  nap(20);
  if (write(post_fd, &v, 8) < 0) perror("post");
  nap(20);
  if (write(pipe_w, "late", 4) < 0) perror("late");
  return 0;
}
static void threads(void) {
  int p[2], ep = epoll_create1(EPOLL_CLOEXEC);
  char b[16] = {0};
  pthread_t t;
  post_fd = eventfd(0, 0);
  R(pipe(p));
  pipe_w = p[1];
  R(ctl(ep, EPOLL_CTL_ADD, post_fd, EPOLLIN, 51));
  pthread_create(&t, 0, poster, 0);
  wait1("blocked until posted", ep, -1);
  R(read(p[0], b, sizeof b)); // blocks until the thread writes
  printf("got: %s\n", b);
  pthread_join(t, 0);
  R(close(ep));
  R(close(post_fd));
  R(close(p[0]));
  R(close(p[1]));
}

int main(void) {
  signal(SIGPIPE, SIG_IGN);
  setvbuf(stdout, 0, _IOLBF, 0);
  pipes();
  eventfds();
  epolls();
  threads();
  printf("done\n");
  return 0;
}
