#!/bin/sh
# Item X86-WINE-FEX-CI (measurement only): one matrix cell = one Wine build + one x86 emulator dll, on real arm64 Linux.
#   WINE_SRC=apk  Alpine edge `wine` (run inside an alpine:edge container)
#   WINE_SRC=apt  the distro `wine` of an Ubuntu container
#   WINE_SRC=ho   Hangover's Wine debs ($DL/ho/*.deb) on the Ubuntu 24.04 runner itself (glibc)
#   FEX_SRC=apk   Alpine edge `fex-emu` (xtajit.dll, Wine's default name; no registry key)
#   FEX_SRC=ppa   FEX PPA dlls ($DL/ppa): libwow64fex.dll for i386, libarm64ecfex.dll for amd64 (registry keys below)
#   FEX_SRC=ho    Hangover's FEX dlls ($DL/ho-dll), same names and keys as ppa
#   FEX_SRC=box   Hangover's wowbox64.dll (box64 WoW64) for i386: a second emulator, to tell a FEX bug from a Wine bug
# Wine 11 picks the i386 emulator from HKLM\Software\Microsoft\Wow64\x86 (default value), else xtajit.dll; amd64 from
# ...\Wow64\amd64, else xtajit64.dll. Runs hello32.exe (i686) and hello64.exe (x86-64), each twice (time limit RUN_T s),
# then once with WINEDEBUG=+loaddll,+seh for the log. Ends with === SUMMARY ===.
#   WRAP=proot        run the .exe under proot (ptrace, no CPU emulation)
#   WRAP=qemu QCPU=x  run the .exe under proot -q "qemu-aarch64 -cpu x" (aarch64 emulated on aarch64): the study saw the
#                     same i386 crash under qemu + proot as in the page; this tells a CPU-emulation cause from musl
# (wineboot and wineserver stay native.)
set -u
CELL=${CELL:-cell}; DL=${DL:-/w/dl}; EXE=${EXE:-/w/exe}; RUN_T=${RUN_T:-180}
OUT=${OUT:-/w/out/$CELL}; mkdir -p "$OUT"
SUDO=; [ "$(id -u)" = 0 ] || SUDO=sudo
now() { cut -d' ' -f1 /proc/uptime; }
dt() { awk -v a="$1" -v b="$2" 'BEGIN{printf "%.1f", b-a}'; }
R=""   # summary rows
add() { R="$R$1
"; echo "$1"; }
fin() { echo "=== SUMMARY ==="; printf '%s' "$R"; echo "CELL $CELL: $1"; exit 0; }

echo "CELL $CELL: $(uname -m), $(nproc) cores, $(grep ^PRETTY_NAME= /etc/os-release | cut -d= -f2), wine=$WINE_SRC emu=$FEX_SRC"
t0=$(now)
case $WINE_SRC in
apk)
  printf '%s\n' https://dl-cdn.alpinelinux.org/alpine/edge/main https://dl-cdn.alpinelinux.org/alpine/edge/community \
    https://dl-cdn.alpinelinux.org/alpine/edge/testing > /etc/apk/repositories
  P="wine"; [ "$FEX_SRC" = apk ] && P="$P fex-emu"; [ -n "${WRAP:-}" ] && P="$P proot qemu-aarch64"
  apk add -q $P > "$OUT/install.txt" 2>&1 || { tail -5 "$OUT/install.txt"; add "install: FAIL"; fin FAIL; }
  WV=$(apk info -e -v wine 2>/dev/null); FV=$(apk info -e -v fex-emu 2>/dev/null) ;;
apt)
  export DEBIAN_FRONTEND=noninteractive
  { apt-get update -q && apt-get install -y -q --no-install-recommends wine ca-certificates; } > "$OUT/install.txt" 2>&1 \
    || { tail -5 "$OUT/install.txt"; add "install: FAIL"; fin FAIL; }
  WV=$(dpkg-query -W -f '${Package} ${Version}\n' 'wine*' 2>/dev/null | tr '\n' ' ') ;;
ho)
  export DEBIAN_FRONTEND=noninteractive
  { $SUDO apt-get update -q && $SUDO apt-get install -y -q "$DL"/ho/*.deb; } > "$OUT/install.txt" 2>&1 \
    || { tail -8 "$OUT/install.txt"; add "install: FAIL"; fin FAIL; }
  WV=$(dpkg-query -W -f '${Package} ${Version}\n' 'hangover*' 2>/dev/null | tr '\n' ' ') ;;
esac
t1=$(now)
add "install: $(dt "$t0" "$t1") s"
command -v wine > /dev/null || { add "wine: not found"; fin FAIL; }
add "wine: $(wine --version 2>/dev/null) ($WV)"
A=$(find /usr /opt -xdev -type d -name aarch64-windows -path '*wine*' 2>/dev/null | head -1)
add "wine dirs: $A ; $(ls "$(dirname "$A")" 2>/dev/null | tr '\n' ' ')"
case $FEX_SRC in
apk) X86=xtajit.dll; X64=xtajit64.dll; add "fex: $FV; dlls: $(apk info -L fex-emu 2>/dev/null | grep -i '\.dll$' | tr '\n' ' ')" ;;
ppa|ho)
  D=$DL/ppa; [ "$FEX_SRC" = ho ] && D=$DL/ho-dll
  X86=libwow64fex.dll; X64=libarm64ecfex.dll
  for f in $X86 $X64; do [ -f "$D/$f" ] && $SUDO cp "$D/$f" "$A/"; done
  add "fex: $FEX_SRC $(cat "$D/VERSION" 2>/dev/null); dlls: $(cd "$D" && ls -s *.dll 2>/dev/null | tr '\n' ' ')" ;;
box)
  D=$DL/ho-dll; X86=wowbox64.dll; X64=none
  [ -f "$D/$X86" ] && $SUDO cp "$D/$X86" "$A/" || { add "box: wowbox64.dll not in Hangover release"; fin FAIL; }
  add "emu: box64 $(cat "$D/VERSION" 2>/dev/null) $(ls -s "$D/$X86")" ;;
esac
export WINEPREFIX=$HOME/.wine-$CELL WINEDEBUG=-all
unset DISPLAY WAYLAND_DISPLAY
t2=$(now)
timeout 300 wineboot -i > "$OUT/wineboot.txt" 2>&1; rb=$?; wineserver -w 2>/dev/null
t3=$(now)
add "wineboot: rc=$rb $(dt "$t2" "$t3") s"
if [ "$FEX_SRC" != apk ]; then
  wine reg add 'HKLM\Software\Microsoft\Wow64\x86' /ve /d "$X86" /f > /dev/null 2>&1
  [ "$X64" != none ] && wine reg add 'HKLM\Software\Microsoft\Wow64\amd64' /ve /d "$X64" /f > /dev/null 2>&1
  wineserver -w 2>/dev/null
  add "registry: x86=$X86 amd64=$X64"
  export HODLL=$X86 HODLL64=$X64   # older Hangover names; harmless otherwise
fi
RUNS="1 2"; [ -n "${WRAP:-}" ] && RUNS=1
runw() {   # runw TIME exe: wine under the wrapper, with a native wineserver already up
  wineserver -p 30 2>/dev/null
  case ${WRAP:-} in
  proot) PROOT_NO_SECCOMP=1 timeout "$1" proot wine "$2" ;;
  qemu) PROOT_NO_SECCOMP=1 timeout "$1" proot -q "qemu-aarch64 -cpu $QCPU" wine "$2" ;;
  *) timeout "$1" wine "$2" ;;
  esac; }
[ -n "${WRAP:-}" ] && add "wrap: $WRAP ${QCPU:-} ($(proot --version 2>&1 | grep -m1 -io 'proot v[0-9.]*') $(qemu-aarch64 --version 2>&1 | head -1))"
cp "$EXE"/hello32.exe "$EXE"/hello64.exe "$WINEPREFIX/drive_c/"
cd "$WINEPREFIX/drive_c"
OKN=0
for e in hello32 hello64; do
  for i in $RUNS; do
    a=$(now); WINEDEBUG=err+all runw "$RUN_T" "$e.exe" > "$OUT/$e-$i.out" 2> "$OUT/$e-$i.err"; rc=$?; b=$(now)
    wineserver -k 2>/dev/null; wineserver -w 2>/dev/null
    so=$(grep -m1 'hello-exe' "$OUT/$e-$i.out")
    ex=$(grep -v -E 'winebth|ntoskrnl|vulkan|nodrv_|systray' "$OUT/$e-$i.err" | grep -m1 -iE 'exception|overflow|err:|wine:|could not|failed' | cut -c1-160)
    st=FAIL; [ -n "$so" ] && st=OK
    add "$e run$i: $st rc=$rc $(dt "$a" "$b") s out='$so' first_err='$ex'"
    [ $i = 1 ] && [ $st = OK ] && OKN=$((OKN+1))
  done
  WINEDEBUG=+loaddll,+seh,+process runw "$RUN_T" "$e.exe" > "$OUT/$e-dbg.out" 2> "$OUT/$e-dbg.err"
  wineserver -k 2>/dev/null; wineserver -w 2>/dev/null
  add "$e emulator loaded: $(grep -m3 -iE 'xtajit|wow64fex|arm64ecfex|wowbox64' "$OUT/$e-dbg.err" | sed 's/.*Loaded //' | cut -c1-90 | tr '\n' ' ')"
done
[ $OKN = 2 ] && fin "OK (2/2 print)"
[ $OKN = 1 ] && fin "PARTIAL (1/2 print)"
fin "FAIL (0/2 print)"
