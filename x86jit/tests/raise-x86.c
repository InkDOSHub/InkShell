// PROTON-P1: raise and abort as Linux answers them (Wine's failed assert ends in abort). A handler runs, an ignored
// signal does nothing, then abort() ends the program by SIGABRT. Prints one line per step; the test compares with
// the same program run natively, and the end (native: killed by SIGABRT; run-node: exit 134 = 128 + 6).
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static volatile int got;
static void on(int s) { got = s; }
int main(int argc, char **argv) {
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on;
  sigaction(SIGUSR1, &sa, 0);
  printf("raise SIGUSR1 with a handler: %d, handler saw %d\n", raise(SIGUSR1), got);
  printf("raise SIGCHLD (default: ignore): %d\n", raise(SIGCHLD));
  signal(SIGUSR2, SIG_IGN);
  printf("raise SIGUSR2 ignored: %d\n", raise(SIGUSR2));
  printf("abort next\n");
  fflush(stdout);
  if (argc > 1) raise(SIGTERM);
  abort();
  printf("after abort (never)\n");
  return 0;
}
