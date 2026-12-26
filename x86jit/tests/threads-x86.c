// X86-THREADS: pthreads under x86run. Prints only deterministic lines, so the output equals native Linux.
// Built static with musl (tests/build.sh) and dynamic with glibc (glibc tries clone3 first, then clone).
#include <pthread.h>
#include <semaphore.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <errno.h>
#include <xmmintrin.h>

#define N 4
#define LOOPS 100000

static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static long counter;
static __thread long tls_value;

static void *add(void *p) {
  long id = (long)p;
  tls_value = id * 1000;
  for (int i = 0; i < LOOPS; i++) {
    pthread_mutex_lock(&mu);
    counter++;
    pthread_mutex_unlock(&mu);
    if (i % 25000 == 0) sched_yield();
  }
  return (void *)(tls_value + id); // differs per thread only if TLS is per thread
}

// ping-pong over a condition variable: the two threads must alternate
static pthread_mutex_t pm = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t pc = PTHREAD_COND_INITIALIZER;
static int turn, rounds;
static char trail[64];

static void *pong(void *p) {
  (void)p;
  for (int i = 0; i < 10; i++) {
    pthread_mutex_lock(&pm);
    while (turn != 1) pthread_cond_wait(&pc, &pm);
    trail[rounds++] = 'o';
    turn = 0;
    pthread_cond_signal(&pc);
    pthread_mutex_unlock(&pm);
  }
  return 0;
}

static sem_t done;
static void *detached(void *p) {
  (void)p;
  sem_post(&done);
  return 0;
}

// MXCSR is per thread: main rounds down, the thread inherits that and switches to round up; the two hand the CPU
// back and forth over semaphores and each must still see its own rounding mode (RC = MXCSR bits 14:13).
static sem_t to_thr, to_main;
static int thr_seen[4];
static void *mx_thread(void *p) {
  (void)p;
  thr_seen[0] = (_mm_getcsr() >> 13) & 3; // inherited from main: 1 (down)
  _mm_setcsr((_mm_getcsr() & ~0x6000u) | 0x4000u); // up
  for (int i = 1; i < 4; i++) {
    sem_post(&to_main);
    sem_wait(&to_thr);
    thr_seen[i] = (_mm_getcsr() >> 13) & 3;
  }
  return 0;
}

// `threads-x86 deadlock`: two threads take two mutexes in opposite order. Native Linux hangs here; x86run must end
// the program with one line on stderr (all threads wait on a futex) instead.
static pthread_mutex_t ma = PTHREAD_MUTEX_INITIALIZER, mb = PTHREAD_MUTEX_INITIALIZER;
static sem_t both;
static void *ab(void *p) {
  (void)p;
  pthread_mutex_lock(&mb);
  sem_post(&both);
  sem_wait(&both);
  pthread_mutex_lock(&ma);
  return 0;
}

int main(int argc, char **argv) {
  pthread_t t[N];
  if (argc > 1 && !strcmp(argv[1], "deadlock")) {
    sem_init(&both, 0, 0);
    pthread_mutex_lock(&ma);
    pthread_create(&t[0], 0, ab, 0);
    sem_wait(&both);
    sem_post(&both);
    pthread_mutex_lock(&mb);
    printf("not reached\n");
    return 0;
  }
  tls_value = -1;
  for (long i = 0; i < N; i++)
    if (pthread_create(&t[i], 0, add, (void *)i)) return printf("create failed\n"), 1;
  long sum = 0;
  for (int i = 0; i < N; i++) {
    void *r;
    pthread_join(t[i], &r);
    sum += (long)r;
  }
  printf("mutex: counter %ld (want %d)\n", counter, N * LOOPS);
  printf("tls: join sum %ld (want %d), main still %ld\n", sum, 6006, tls_value);

  pthread_t q;
  pthread_create(&q, 0, pong, 0);
  for (int i = 0; i < 10; i++) {
    pthread_mutex_lock(&pm);
    while (turn != 0) pthread_cond_wait(&pc, &pm);
    trail[rounds++] = 'p';
    turn = 1;
    pthread_cond_signal(&pc);
    pthread_mutex_unlock(&pm);
  }
  pthread_join(q, 0);
  printf("condvar: %s\n", trail);

  sem_init(&done, 0, 0);
  pthread_attr_t at;
  pthread_attr_init(&at);
  pthread_attr_setdetachstate(&at, PTHREAD_CREATE_DETACHED);
  for (int i = 0; i < 3; i++) pthread_create(&q, &at, detached, 0);
  for (int i = 0; i < 3; i++) sem_wait(&done);
  printf("detached: 3 posts seen\n");

  // a timed wait that nobody signals: must come back with ETIMEDOUT after ~50 ms
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  ts.tv_nsec += 50000000;
  if (ts.tv_nsec >= 1000000000) ts.tv_sec++, ts.tv_nsec -= 1000000000;
  pthread_mutex_lock(&pm);
  int rc = pthread_cond_timedwait(&pc, &pm, &ts);
  pthread_mutex_unlock(&pm);
  printf("timedwait: %s\n", rc == ETIMEDOUT ? "ETIMEDOUT" : strerror(rc));

  unsigned csr0 = _mm_getcsr();
  sem_init(&to_thr, 0, 0);
  sem_init(&to_main, 0, 0);
  _mm_setcsr((csr0 & ~0x6000u) | 0x2000u); // down
  int main_seen[3];
  pthread_create(&q, 0, mx_thread, 0);
  for (int i = 0; i < 3; i++) {
    sem_wait(&to_main);
    main_seen[i] = (_mm_getcsr() >> 13) & 3;
    sem_post(&to_thr);
  }
  pthread_join(q, 0);
  _mm_setcsr(csr0);
  printf("mxcsr: main RC %d%d%d (want 111), thread RC %d%d%d%d (want 1222)\n", main_seen[0], main_seen[1],
         main_seen[2], thr_seen[0], thr_seen[1], thr_seen[2], thr_seen[3]);
  printf("threads: OK\n");
  return 0;
}
