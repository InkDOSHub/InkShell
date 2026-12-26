#!/bin/sh
# SPDX-License-Identifier: MIT
# Item MESA-KOPPER: builds Mesa's libEGL.so.1 (Mesa 26.1.6, the version of Alpine v3.24's mesa-egl 26.1.6-r0) with
# 0001-egl-zink-software-path.patch, into libEGL.so.1.gz here. Run it in an alpine:3.24 aarch64 container (as root):
#   docker run --rm --platform linux/arm64 -v "$PWD:/src" -w /src alpine:3.24 sh vendor/mesa-egl/build.sh
# Only libEGL is built. Its feature options are Alpine's for everything libEGL sees (platforms x11,wayland, gbm, glx=dri,
# libdrm, expat, zstd, xmlconfig), so it imports the same versioned symbols from Alpine's libgallium-26.1.6.so; the gate
# below checks that against the real Alpine files, then prints the size and sha256.
set -eu
cd "$(dirname "$0")"
V=26.1.6
R=26.1.6-r0
# sha512 of the tarball, as in Alpine's aports main/mesa/APKBUILD (3.24-stable)
SUM=6746b73f5b87e8ff3723eee586b4b5f033dbe6d13cd0309d743b7fa484c350268859ec8ff21aadcbca7a04070cdaa7828146dd28dde4b1935bb879891d687f0b
[ "$(uname -m)" = aarch64 ] || { echo "needs aarch64 (alpine:3.24 arm64), not $(uname -m)"; exit 1; }
grep -q '^3\.24\.' /etc/alpine-release || { echo "needs Alpine 3.24, not $(cat /etc/alpine-release)"; exit 1; }

apk add -q build-base meson py3-mako py3-yaml py3-packaging pkgconf bison flex glslang curl patch file \
  libdrm-dev wayland-dev wayland-protocols expat-dev libx11-dev libxext-dev libxfixes-dev libxshmfence-dev \
  libxxf86vm-dev libxrandr-dev libxcb-dev xorgproto zlib-dev zstd-dev \
  "mesa-egl=$R" "mesa-dri-gallium=$R" "mesa-gbm=$R"

w=$(mktemp -d)
trap 'rm -rf "$w"' EXIT
curl -fsSL -o "$w/mesa.tar.xz" "https://archive.mesa3d.org/mesa-$V.tar.xz"
echo "$SUM  $w/mesa.tar.xz" | sha512sum -c - > /dev/null
tar -xJf "$w/mesa.tar.xz" -C "$w"
patch -d "$w/mesa-$V" -p1 < 0001-egl-zink-software-path.patch

# abuild's flags (Alpine's /etc/abuild.conf) and abuild-meson's buildtype, so the code is built as Alpine builds it
export CFLAGS="-Os -fstack-clash-protection -Wformat -Werror=format-security" CXXFLAGS="-Os -fstack-clash-protection -Wformat -Werror=format-security"
meson setup "$w/b" "$w/mesa-$V" --prefix=/usr --buildtype=plain -Db_ndebug=true -Db_lto=false \
  -Dplatforms=x11,wayland -Dgallium-drivers=zink -Dvulkan-drivers= -Dllvm=disabled -Dglx=dri -Dgbm=enabled -Degl=enabled \
  -Dopengl=true -Dgles1=enabled -Dgles2=enabled -Dexpat=enabled -Dzstd=enabled -Dxmlconfig=enabled -Dshader-cache=enabled \
  -Dallow-kcmp=enabled -Dxlib-lease=disabled -Dgallium-va=disabled -Dvideo-codecs= -Dgallium-rusticl=false -Dtools= > "$w/setup.txt" ||
  { tail -30 "$w/setup.txt"; exit 1; }
ninja -C "$w/b" src/egl/libEGL.so.1.0.0 > "$w/ninja.txt" || { tail -30 "$w/ninja.txt"; exit 1; }
cp "$w/b/src/egl/libEGL.so.1.0.0" "$w/libEGL.so.1"
strip --strip-unneeded "$w/libEGL.so.1"

# gate: against the real Alpine files
bad=0
say() { echo "$1 $2"; [ "$1" = OK ] || bad=$((bad + 1)); }
und() { readelf -W --dyn-syms "$1" | awk '$7=="UND" && $8 ~ /@/ {print $8}' | sort -u; }
def() { readelf -W --dyn-syms "$1" | awk '$7!="UND" && $5!="LOCAL" && $8!="" {print $8}' | sed 's/@@/@/' | sort -u; }
G=/usr/lib/libgallium-$V.so
A=$(readlink -f /usr/lib/libEGL.so.1)
und "$w/libEGL.so.1" | grep "@LIBGALLIUM\|@.*gallium" > "$w/need.txt" || :
def "$G" | sed 's/@.*//' > "$w/have.txt"
n=$(wc -l < "$w/need.txt")
miss=$(sed 's/@.*//' "$w/need.txt" | grep -vxFf "$w/have.txt" | tr '\n' ' ')
[ "$n" -gt 0 ] && [ -z "$miss" ] && say OK "every libgallium symbol libEGL imports ($n) is exported by Alpine's $G" ||
  say FAIL "libgallium imports: $n, missing in Alpine's $G: ${miss:-none}"
und "$A" | grep "@LIBGALLIUM\|@.*gallium" | sort > "$w/need-alpine.txt" || :
cmp -s "$w/need.txt" "$w/need-alpine.txt" && say OK "the same libgallium imports as Alpine's libEGL (names and versions)" ||
  say FAIL "libgallium imports differ from Alpine's libEGL: $(diff "$w/need-alpine.txt" "$w/need.txt" | grep '^[<>]' | head -5 | tr '\n' ' ')"
def "$w/libEGL.so.1" > "$w/exp.txt"
def "$A" > "$w/exp-alpine.txt"
cmp -s "$w/exp.txt" "$w/exp-alpine.txt" && say OK "the same exports as Alpine's libEGL ($(wc -l < "$w/exp.txt"))" ||
  say FAIL "exports differ from Alpine's libEGL: $(diff "$w/exp-alpine.txt" "$w/exp.txt" | grep '^[<>]' | head -5 | tr '\n' ' ')"
nd() { readelf -d "$1" | awk '/NEEDED/ {print $5}' | sort | tr '\n' ' '; }
[ "$(nd "$w/libEGL.so.1")" = "$(nd "$A")" ] && say OK "the same NEEDED libraries as Alpine's libEGL: $(nd "$A")" ||
  say FAIL "NEEDED differs: ours $(nd "$w/libEGL.so.1") / Alpine $(nd "$A")"
grep -q 'zink_asked' "$w/mesa-$V/src/egl/main/eglapi.c" && say OK "the patch is in the built source" || say FAIL "the patch is not applied"
# it loads next to Alpine's libgallium and initializes a display (no Vulkan device here: Zink fails, then llvmpipe as before)
cat > "$w/t.c" << 'EOF'
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <stdio.h>
int main(void) {
  EGLDisplay d = eglGetPlatformDisplay(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL);
  EGLint a, b;
  if (!eglInitialize(d, &a, &b)) { printf("INIT-FAIL 0x%x\n", eglGetError()); return 1; }
  printf("INIT-OK %d.%d %s\n", a, b, eglQueryString(d, EGL_VENDOR));
  return 0;
}
EOF
mkdir -p "$w/lib" && cp "$w/libEGL.so.1" "$w/lib/" && ln -s libEGL.so.1 "$w/lib/libEGL.so"
cc -I"$w/mesa-$V/include" -o "$w/t" "$w/t.c" -L"$w/lib" -lEGL
r=$(LD_LIBRARY_PATH="$w/lib" MESA_LOADER_DRIVER_OVERRIDE=zink EGL_LOG_LEVEL=debug "$w/t" 2>&1 || :)
echo "$r" | tail -n 12
echo "$r" | grep -q '^INIT-OK' && say OK "the new libEGL initializes a surfaceless display next to Alpine's libgallium (zink asked)" ||
  say FAIL "the new libEGL does not initialize: $(echo "$r" | tail -n 2 | tr '\n' ' ')"
r=$(LD_LIBRARY_PATH="$w/lib" "$w/t" 2>&1 || :)
echo "$r" | grep -q '^INIT-OK' && say OK "without zink asked it initializes as before: $(echo "$r" | grep INIT)" || say FAIL "without zink: $r"

gzip -9n < "$w/libEGL.so.1" > libEGL.so.1.gz
chmod 644 libEGL.so.1.gz
echo "=== SUMMARY ==="
echo "INFO libEGL.so.1 $(stat -c %s "$w/libEGL.so.1") B (Alpine's $(stat -c %s "$A") B), gzip -9 $(stat -c %s libEGL.so.1.gz) B"
echo "INFO sha256 libEGL.so.1 $(sha256sum "$w/libEGL.so.1" | cut -d' ' -f1)"
echo "INFO sha256 libEGL.so.1.gz $(sha256sum libEGL.so.1.gz | cut -d' ' -f1)"
echo "RESULT $([ $bad = 0 ] && echo OK || echo FAIL) $bad problems"
[ $bad = 0 ]
