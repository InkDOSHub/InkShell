#!/bin/sh
# Builds winefex/winefex-2612.1.tar.gz (item WINE-FEX-PKG), the file `winefex-setup` fetches with `dl site:`.
# Inputs: FEX's PPA package fex-emu-wine 2612.1-1~n (arm64, pinned sha256; its two PE DLLs are Windows binaries, the same
# on any distribution) and hello32.exe / hello64.exe built from hello.c with mingw-w64:
#   i686-w64-mingw32-gcc -O1 -o hello32.exe hello.c; x86_64-w64-mingw32-gcc -O1 -o hello64.exe hello.c
# (EXE=DIR with both, else they are built here). Needs curl, ar, tar with zstd, sha256sum.
# usage: sh winefex/build.sh [EXE=/dir/with/exes]
set -e
DEB_URL='https://ppa.launchpadcontent.net/fex-emu/fex/ubuntu/pool/main/f/fex-emu-wine/fex-emu-wine_2612.1-1~n_arm64.deb'
DEB_SHA=316b86d2d02f517759a1ac8b12092933bd5f9281a9b0cfb5a730ad121d1e31e2
HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
curl -sSfL -o "$T/fex.deb" "$DEB_URL"
echo "$DEB_SHA  $T/fex.deb" | sha256sum -c -
(cd "$T" && ar x fex.deb && mkdir x && tar -xf data.tar.* -C x)
R=$T/root; W=$R/usr/lib/wine/aarch64-windows; S=$R/usr/local/share/winefex
mkdir -p "$W" "$S"
cp "$T/x/usr/lib/wine/aarch64-windows/libwow64fex.dll" "$W/xtajit.dll"   # WoW64: 32-bit x86
cp "$T/x/usr/lib/wine/aarch64-windows/libarm64ecfex.dll" "$W/"           # ARM64EC: 64-bit x86 (HKLM\...\Wow64\amd64)
if [ -n "${EXE:-}" ]; then cp "$EXE/hello32.exe" "$EXE/hello64.exe" "$S/"; else
  i686-w64-mingw32-gcc -O1 -o "$S/hello32.exe" "$HERE/hello.c"
  x86_64-w64-mingw32-gcc -O1 -o "$S/hello64.exe" "$HERE/hello.c"
fi
cp "$HERE/trim.txt" "$HERE/LICENSE.FEX" "$HERE/LICENSE.bundled" "$S/"
echo "fex-emu-wine 2612.1-1~n" > "$S/VERSION"
# files only (no directory entries: extracting at / must not change /usr's modes), owner root
(cd "$R" && find . -type f | sed 's|^\./||' | sort > "$T/list" &&
  tar --owner=0 --group=0 --numeric-owner --mtime=2026-12-30 --no-recursion -T "$T/list" -cf - | gzip -9n > "$HERE/winefex-2612.1.tar.gz")
sha256sum "$HERE/winefex-2612.1.tar.gz"
