/* inkfast (item FAST-DISPATCH, InkShell, MIT): the quick half of /usr/local/sbin/inksoc-fast (inksoc-uk-setup, item M15b).
 *
 * grep, sort, gzip, md5sum/sha*sum... in /usr/local/sbin are links to this program. The common case goes straight to the
 * WebAssembly build in /usr/local/bin (one exec, no shell): owner iPhone v305, `?wasiprof=1`, grep -c from dash: "before" 4.6 ms,
 * most of it the BusyBox sh script picking the build. Anything else (INKSOC_BUSYBOX set, find, a caller that is find or xargs,
 * gzip --test/--list, the WebAssembly build not installed yet) runs the script /usr/local/sbin/inksoc-fast as before, with
 * INKFAST_NAME=the name called (the script reads it in place of $0).
 * Built freestanding (no libc) for aarch64 Linux: tools/inkwasi/build-inkfast.sh. */
typedef long i64;

static i64 sc(i64 n, i64 a, i64 b, i64 c, i64 d)
{
  register i64 x8 __asm__("x8") = n;
  register i64 x0 __asm__("x0") = a;
  register i64 x1 __asm__("x1") = b;
  register i64 x2 __asm__("x2") = c;
  register i64 x3 __asm__("x3") = d;
  __asm__ volatile("svc 0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3) : "memory");
  return x0;
}
enum { A_FACCESSAT = 48, A_OPENAT = 56, A_CLOSE = 57, A_READ = 63, A_WRITE = 64, A_EXIT_GROUP = 94, A_GETPPID = 173, A_EXECVE = 221 };

static int eq(const char *a, const char *b) { while (*a && *a == *b) a++, b++; return *a == *b; }
static int pre(const char *s, const char *p) { while (*p && *s == *p) s++, p++; return !*p; }
static char *cat(char *d, const char *s) { while (*s) *d++ = *s++; *d = 0; return d; }

#define SCRIPT "/usr/local/sbin/inksoc-fast"

__attribute__((used)) void cmain(i64 *sp)
{
  int argc = (int)sp[0];
  char **argv = (char **)(sp + 1), **envp = argv + argc + 1;
  const char *n = argv[0];
  for (const char *p = argv[0]; *p; p++) if (*p == '/') n = p + 1;
  int slow = eq(n, "find") || eq(n, "inkfast");
  for (char **e = envp; *e && !slow; e++) if (pre(*e, "INKSOC_BUSYBOX=") && (*e)[15]) slow = 1;
  if (!slow && (eq(n, "gzip") || eq(n, "gunzip") || eq(n, "zcat")))
    for (int i = 1; i < argc && !slow; i++) {
      const char *a = argv[i];
      if (eq(a, "--")) break;
      if (eq(a, "--test") || eq(a, "--list")) slow = 1;
      else if (a[0] == '-' && a[1] != '-') for (const char *p = a + 1; *p; p++) if (*p == 't' || *p == 'l') slow = 1;
    }
  char w[96], b[64];
  char *q = cat(w, "/usr/local/bin/");
  int k = 0; while (n[k] && k < 60) k++;
  if (n[k]) slow = 1; else cat(q, n);
  if (!slow && sc(A_FACCESSAT, -100, (i64)w, 1 /* X_OK */, 0) != 0) slow = 1;
  /* item HOST-WAIT: the page touches this once its WebAssembly host answers; before that (early boot) BusyBox, via the script */
  if (!slow && sc(A_FACCESSAT, -100, (i64)"/run/inksoc-wasi-up", 0 /* F_OK */, 0) != 0) slow = 1;
  if (!slow) { /* called by find or xargs (per-file calls): BusyBox, as the script decides */
    char path[40], *t = cat(path, "/proc/"), d[24]; int m = 0;
    i64 pp = sc(A_GETPPID, 0, 0, 0, 0);
    do d[m++] = (char)('0' + pp % 10); while ((pp /= 10) && m < 20);
    while (m) *t++ = d[--m];
    cat(t, "/comm");
    i64 fd = sc(A_OPENAT, -100, (i64)path, 0x80000, 0);
    if (fd >= 0) {
      i64 r = sc(A_READ, fd, (i64)b, sizeof b - 1, 0);
      sc(A_CLOSE, fd, 0, 0, 0);
      if (r > 0) { b[r] = 0; if (b[r - 1] == '\n') b[r - 1] = 0; if (eq(b, "find") || eq(b, "xargs")) slow = 1; }
    }
  }
  if (!slow) {
    argv[0] = w; /* as the script's exec $w "$@" */
    sc(A_EXECVE, (i64)w, (i64)argv, (i64)envp, 0);
  }
  /* the script: INKFAST_NAME=n added in front of the environment (room: the stack above envp is the caller's strings) */
  int ne = 0; while (envp[ne]) ne++;
  char *nenv[ne + 2], nv[80];
  cat(cat(nv, "INKFAST_NAME="), k <= 60 ? n : "");
  nenv[0] = nv;
  for (int i = 0; i <= ne; i++) nenv[i + 1] = envp[i];
  char *nargv[argc + 1];
  nargv[0] = SCRIPT;
  for (int i = 1; i <= argc; i++) nargv[i] = argv[i];
  sc(A_EXECVE, (i64)SCRIPT, (i64)nargv, (i64)nenv, 0);
  static const char m[] = "inkfast: cannot run " SCRIPT "\n";
  sc(A_WRITE, 2, (i64)m, sizeof m - 1, 0);
  for (;;) sc(A_EXIT_GROUP, 127, 0, 0, 0);
}

__attribute__((naked, noreturn)) void _start(void)
{
  __asm__ volatile("mov x0, sp\n\tbl cmain\n\tmov x0, #127\n\tmov x8, #94\n\tsvc 0");
}
