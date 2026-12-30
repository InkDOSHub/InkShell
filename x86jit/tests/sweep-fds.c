// X86-SWEEP: the run-node file calls that ls, du, bash and gzip -c showed wrong (tests/sweep-fds.mjs runs this natively
// and under x86jit and compares stdout byte for byte). Run in a directory holding "file" (12 bytes "0123456789ab"),
// "link" -> "file" and the directory "sub".
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <unistd.h>

static void say(const char *s) { write(1, s, strlen(s)); }

int main(void) {
  char b[64];
  struct stat st;
  // 1. stdout keeps raw bytes: write and writev of non-UTF-8 bytes
  unsigned char raw[4] = {0x80, 0xff, 0xc3, 0x0a};
  write(1, raw, 4);
  struct iovec iv[2] = {{raw, 2}, {"\xe2\x82\n", 3}};
  writev(1, iv, 2);
  // 2. lstat and fstatat(AT_SYMLINK_NOFOLLOW) see the link; stat follows it; nlink and blocks are the file's
  lstat("link", &st);
  printf("lstat link: lnk=%d size=%ld\n", S_ISLNK(st.st_mode), (long)st.st_size);
  fstatat(AT_FDCWD, "link", &st, AT_SYMLINK_NOFOLLOW);
  printf("fstatat nofollow: lnk=%d\n", S_ISLNK(st.st_mode));
  stat("link", &st);
  printf("stat link: reg=%d size=%ld blocks=%ld\n", S_ISREG(st.st_mode), (long)st.st_size, (long)st.st_blocks);
  stat(".", &st);
  printf("stat dir: nlink=%ld\n", (long)st.st_nlink);
  fflush(stdout);
  // 3. dup, dup2, dup3, F_DUPFD share the offset; F_GETFD on a closed fd is EBADF
  int fd = open("file", O_RDONLY);
  read(fd, b, 2);
  int d1 = dup(fd), d2 = fcntl(fd, F_DUPFD, 20), d3 = fcntl(fd, F_DUPFD_CLOEXEC, 0);
  printf("dup %d, F_DUPFD(20) %d, F_DUPFD_CLOEXEC %d\n", d1 > fd, d2, d3 > fd);
  read(d1, b, 2);
  read(d2, b + 2, 2);
  b[4] = 0;
  printf("shared offset: %s\n", b);
  int e1 = fcntl(50, F_GETFD), n1 = errno, e2 = dup3(fd, fd, 0), n2 = errno;
  printf("F_GETFD closed: %d errno %d; dup3 same fd: %d errno %d\n", e1, n1, e2, n2);
  fflush(stdout);
  int save = dup(0);
  dup2(fd, 0);
  memset(b, 0, sizeof b);
  printf("read 0 after dup2: %zd %s\n", read(0, b, 3), b);
  dup2(save, 0);
  close(save);
  close(d1);
  close(d2);
  close(d3);
  read(fd, b, 1);
  printf("after closing the dups: %c\n", b[0]);
  fflush(stdout);
  // 4. a dup of stdout writes to stdout; dup2 of a file onto 1 writes to the file
  int o = dup(1);
  write(o, "via dup of 1\n", 13);
  int w = open("out.txt", O_WRONLY | O_CREAT | O_TRUNC, 0644);
  dup2(w, 1);
  struct iovec iw[2] = {{"to ", 3}, {"file\n", 5}};
  writev(1, iw, 2);
  dup2(o, 1);
  close(o);
  close(w);
  int r = open("out.txt", O_RDONLY);
  memset(b, 0, sizeof b);
  printf("out.txt: %zd %s", read(r, b, sizeof b - 1), b);
  return 0;
}
