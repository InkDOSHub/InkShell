// x86-matrix row sys-fs: statfs, fstatfs and glibc's statvfs (X86-STATFS). steamcmd checks free space with statvfs64
// and quits with "needs at least 250MB of free disk space" when it fails. Each line is the same natively and under
// x86run: results, errno and yes/no facts only, no sizes that differ by machine. MIT, clean room: from the man pages.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/statfs.h>
#include <sys/statvfs.h>
#include <sys/syscall.h>
#include <unistd.h>

static const unsigned long MB250 = 250ul << 20;

static void sayfs(const char *what, long r, const struct statfs *s) {
  if (r < 0) {
    printf("%s = %ld errno %s\n", what, r, strerrorname_np(errno));
    return;
  }
  printf("%s = 0, bsize > 0 %s, 250 MB free %s, blocks >= free %s, namelen %ld\n", what, s->f_bsize > 0 ? "yes" : "no",
         (unsigned long)s->f_bavail * s->f_bsize >= MB250 ? "yes" : "no", s->f_blocks >= s->f_bfree && s->f_bfree >= s->f_bavail ? "yes" : "no",
         (long)s->f_namelen);
}

int main(int argc, char **argv) {
  struct statfs s;
  struct statvfs v;
  (void)argc;
  int f = open(argv[0], O_RDONLY);
  if (f < 0 || chdir("/tmp")) return 2;
  memset(&s, 0, sizeof s);
  sayfs("statfs .", syscall(SYS_statfs, ".", &s), &s);
  sayfs("statfs /", syscall(SYS_statfs, "/", &s), &s);
  sayfs("fstatfs program", syscall(SYS_fstatfs, f, &s), &s);
  sayfs("statfs missing", syscall(SYS_statfs, "/no-such-dir-x86run", &s), &s);
  sayfs("statfs empty", syscall(SYS_statfs, "", &s), &s);
  sayfs("fstatfs bad fd", syscall(SYS_fstatfs, 999, &s), &s);
  long r = statvfs(".", &v);
  if (r < 0)
    printf("statvfs . = %ld errno %s\n", r, strerrorname_np(errno));
  else
    printf("statvfs . = 0, 250 MB free %s, namemax %lu\n", (unsigned long)v.f_bavail * v.f_frsize >= MB250 ? "yes" : "no", v.f_namemax);
  return 0;
}
