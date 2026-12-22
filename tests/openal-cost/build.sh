#!/bin/sh
# GAME-SOUND: builds OpenAL Soft 1.25.2 (LGPL-2.0-or-later, https://openal-soft.org) several ways in an Alpine 3.24 aarch64
# container and runs oabench natively with each and with Alpine's own package. Output: out/<variant>/libopenal.so.1, out/oabench.
# usage: sh build.sh <variant>   variant = alpine | os | o2na | o3 | o3na | o3fm
set -e
cd "$(dirname "$0")"; W=$PWD; V=$1
apk add -q build-base cmake ninja-is-really-ninja alsa-lib-dev openal-soft-dev openal-soft-libs linux-headers
mkdir -p "$W/out/$V"
if [ "$V" = alpine ]; then cp -L /usr/lib/libopenal.so.1 "$W/out/$V/"; gcc -O2 -o "$W/out/oabench" oabench.c -lopenal -lm; cp -L /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 "$W/out/"
else
  cd /tmp; wget -q https://openal-soft.org/openal-releases/openal-soft-1.25.2.tar.bz2; sha256sum openal-soft-1.25.2.tar.bz2; tar -xjf openal-soft-1.25.2.tar.bz2; cd openal-soft-1.25.2
  case $V in *na|*fm) sed -i 's/add_compile_definitions("_GLIBCXX_ASSERTIONS=1")/message(STATUS "no assertions")/' CMakeLists.txt ;; esac
  case $V in os) F=-Os ;; o2na) F=-O2 ;; o3|o3na) F=-O3 ;; o3fm) F='-O3 -fno-trapping-math -fno-signed-zeros -ffinite-math-only -fassociative-math' ;; esac
  cmake -G Ninja -B b -DCMAKE_BUILD_TYPE=None -DCMAKE_C_FLAGS="$F -DNDEBUG" -DCMAKE_CXX_FLAGS="$F -DNDEBUG" -DALSOFT_EXAMPLES=OFF -DALSOFT_UTILS=OFF >/tmp/cm.log 2>&1 || { tail -20 /tmp/cm.log; exit 1; }
  ninja -C b >/tmp/nj.log 2>&1 || { tail -30 /tmp/nj.log; exit 1; }
  strip -o "$W/out/$V/libopenal.so.1" b/libopenal.so.1; cd "$W"; gcc -O2 -o /tmp/oabench oabench.c -lopenal -lm
fi
B=/tmp/oabench; [ "$V" = alpine ] && B="$W/out/oabench"
ls -l "$W/out/$V/libopenal.so.1"
for i in 1 2 3; do LD_LIBRARY_PATH="$W/out/$V" $B 5 | sed "s/^O /N $V /"; done
