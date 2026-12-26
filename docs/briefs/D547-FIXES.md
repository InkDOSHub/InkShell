# D547-FIXES: three small bugs D found on the iPad (app 547, 26/12)

One PR, after X86-GLIBC (#945). Each part is small. The full 8 at the exact final head; bump `?v=` of the changed
served files.

Measure today (D, iPad, app 547, no taps): UPD_MIN worked. `7zzs b` x86run 1626 vs qemu 393 = 4.14x (decompress
5.6x; bigger is better).

## 1. INKUPDATE-SSH
- Bug: `inkupdate` writes the OSC to `/dev/tty`. Over SSH/upterm that's the SSH pty: the page never sees it, and
  the code leaks to the SSH client.
- Fix: write to the page console (`/dev/hvc0`, as `~/.inkbridge/reload` does) when `/dev/tty` isn't it, and never
  to an SSH pty. The page's answer ("already latest" / "updating to N" / no key) comes back into the guest (a file or
  the same channel), so a remote shell sees the result. The nonce rule doesn't change.
- Test: run `inkupdate` from a non-console pty (`script` or a second login) → the page acts, the pty gets no escape
  bytes, and the answer line is printed.

## 2. X86-RELPATH
- Bug: `x86run ./7zzs` makes glibc assert `_dl_get_origin linkval[0]=='/'`: `/proc/self/exe` is relative.
- Fix: x86run passes the realpath of the program, and the stub reports an absolute exe path (readlink of
  `/proc/self/exe`, AT_EXECFN as the user typed it).
- Test: `cd` to the program's folder, `x86run ./7zzs i` and `x86run ./7zz i` (glibc), and the readlink answer is
  absolute.

## 3. TAR-XZ (lower priority; documenting it is enough if no clean fix)
- Bug: busybox `tar xJf 7z2501-linux-x64.tar.xz` gives "corrupted data", while `xz -dc | tar x` works.
- Check: is a real `xz` in the base image, and can tar use it (`tar -I xz`, or GNU tar)? If yes, the smallest change.
  If not, a line in LIMITS with the working command. Don't add a package to the base image just for this without
  numbers (MB).
