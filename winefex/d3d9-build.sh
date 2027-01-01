#!/bin/sh
# Builds winefex/d3d9clear.tar.gz (item DX9-PHONE), the file `winefex-test d3d9` fetches with `dl site:`: the Direct3D 9
# sample tests/dx9/d3d9clear.c (ours, MIT) as d3d9clear64.exe (x86-64, FEX ARM64EC) and d3d9clear32.exe (x86, FEX WoW64),
# with its source, in /usr/local/share/winefex. Deterministic: stripped, no PE time stamp, fixed tar order, owner and
# time, gzip without a name or time (two builds with the same mingw-w64 give the same bytes; built with
# x86_64-w64-mingw32-gcc / i686-w64-mingw32-gcc 13-win32, Ubuntu's gcc-mingw-w64).
# usage: sh winefex/d3d9-build.sh   (then update D9SHA= in overlay/usr/local/bin/winefex-test)
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$HERE/../tests/dx9/d3d9clear.c
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
S=$T/usr/local/share/winefex
mkdir -p "$S"
cp "$SRC" "$S/d3d9clear.c"
F='-O1 -s -Wl,--no-insert-timestamp'
(cd "$S" && x86_64-w64-mingw32-gcc $F -o d3d9clear64.exe d3d9clear.c -ld3d9 -lgdi32 &&
  i686-w64-mingw32-gcc $F -o d3d9clear32.exe d3d9clear.c -ld3d9 -lgdi32)
chmod 644 "$S"/*
(cd "$T" && find usr -type f | sort > "$T/list" &&
  tar --owner=0 --group=0 --numeric-owner --mtime=2027-01-01 --no-recursion -T "$T/list" -cf - | gzip -9n > "$HERE/d3d9clear.tar.gz")
sha256sum "$HERE/d3d9clear.tar.gz"
