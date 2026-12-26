#!/bin/sh
# Item X86-POC (a): Valve's arm64 steamcmd (Linux, glibc) on a native arm64 runner, as a first proof before the InkShell guest.
# MODE=ubuntu    the runner itself (Ubuntu 24.04 arm64, real glibc), with strace for the network calls
# MODE=gcompat   an Alpine 3.24 aarch64 container with Alpine's glibc shim (apk add gcompat): a known no-go, kept only to
#                reproduce it (pthread_rwlockattr_setkind_np: symbol not found, run 51947874712); not run in CI
# MODE=glibc     the same Alpine container with Ubuntu's arm64 libc6 2.39 (LGPL) unpacked into /usr/lib/aarch64-linux-gnu
#                and /lib/ld-linux-aarch64.so.1 (paths musl does not use)
# Each: +login anonymous +app_update 1007 validate (Steamworks SDK Redist, free, anonymous), rerun on exit 42 (self-update).
# Prints STEAM lines, then === SUMMARY ===. No account, password or token is used or stored.
set -u
MODE=${MODE:-ubuntu}
W=${W:-/tmp/steam-$MODE}
BOOT_URL=https://media.steampowered.com/client/steamcmd_linuxarm64.zip.916b609a6c2884f251d29e1dc3eb0aab9747d6f7
BOOT_SHA=f9a67fec7e65f11a0d3965a172d35d632e08d378864f05ecdcef847a1b9633f7
LIBC_URL=http://ports.ubuntu.com/ubuntu-ports/pool/main/g/glibc/libc6_2.39-0ubuntu8.14_arm64.deb
LIBC_SHA=c19b04f568eb86e020b2f5e6726e4c6a28409855fbc0eacd9bdaa9e43be92c2c
fail() { echo "STEAM $MODE: FAIL ($1)"; echo "=== SUMMARY ==="; echo "STEAM $MODE: FAIL ($1)"; exit 1; }
echo "STEAM $MODE: $(uname -m), $(nproc) cores, $(cat /etc/os-release | grep ^PRETTY_NAME= | cut -d= -f2)"
case $MODE in
  gcompat|glibc) apk add -q curl unzip strace binutils xz zstd tar > /tmp/apk.txt 2>&1 || { tail -3 /tmp/apk.txt; fail apk; } ;;
  ubuntu) command -v strace > /dev/null || { sudo apt-get install -y -qq strace > /dev/null 2>&1 || true; } ;;
esac
case $MODE in
  gcompat) apk add -q gcompat > /tmp/apk2.txt 2>&1 || fail 'apk add gcompat'; ls -l /lib/ld-linux-aarch64.so.1 ;;
  glibc)
    curl -sSfL -o /tmp/libc6.deb "$LIBC_URL" || fail 'libc6 download'
    echo "libc6.deb sha256 $(sha256sum /tmp/libc6.deb | cut -d' ' -f1)"
    echo "$LIBC_SHA  /tmp/libc6.deb" | sha256sum -c - || fail 'libc6 sha256'
    mkdir -p /tmp/deb && cd /tmp/deb && ar x /tmp/libc6.deb && mkdir -p root && tar xf data.tar.* -C root || fail 'libc6 unpack'
    cp -a root/usr/lib/aarch64-linux-gnu /usr/lib/ && ln -sf /usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1 /lib/ld-linux-aarch64.so.1
    ls -l /lib/ld-linux-aarch64.so.1; /lib/ld-linux-aarch64.so.1 --version | head -1 ;;
esac
rm -rf "$W" && mkdir -p "$W/home" && cd "$W" || fail mkdir
curl -sSfL -o boot.zip "$BOOT_URL" || fail 'bootstrapper download'
echo "$BOOT_SHA  boot.zip" | sha256sum -c - || fail 'bootstrapper sha256'
unzip -q boot.zip && chmod +x linuxarm64/steamcmd || fail unzip
export HOME="$W/home" CPU_MHZ=2000 LD_LIBRARY_PATH="$W/linuxarm64"
t0=$(date +%s); rc=42; n=0
while [ $rc = 42 ] && [ $n -lt 4 ]; do
  n=$((n + 1))
  strace -f -tt -qq -e trace=socket,connect -o "$W/st$n.txt" ./linuxarm64/steamcmd +force_install_dir "$W/app" \
    +login anonymous +app_update 1007 validate +quit > "$W/out$n.txt" 2>&1
  rc=$?
  echo "STEAM $MODE: run $n exit $rc"; grep -v '^\[ *[0-9]*%\]\|Update state' "$W/out$n.txt" | tail -8
done
t1=$(date +%s)
size=$(du -sm "$W/app" 2>/dev/null | cut -f1)
conn=$(cat "$W"/st*.txt 2>/dev/null | grep -c 'connect(.*AF_INET')
permin=$(cat "$W"/st*.txt 2>/dev/null | grep 'connect(.*AF_INET' | grep -v 'htons(53)' | awk '{print substr($2,1,5)}' \
  | sort | uniq -c | sort -rn | head -1 | awk '{print $1}')
ports=$(cat "$W"/st*.txt 2>/dev/null | grep -o 'connect(.*AF_INET.*htons([0-9]*)' | grep -o 'htons([0-9]*)' \
  | sort | uniq -c | sort -rn | head -6 | tr -s ' ' | tr '\n' ' ')
dgram=$(cat "$W"/st*.txt 2>/dev/null | grep -c 'SOCK_DGRAM')
cms=$(grep -h 'GetCMListForConnect' "$W"/home/Steam/logs/connection_log.txt 2>/dev/null | tail -1 | sed 's/.*-- //')
echo "STEAM $MODE: network: $conn TCP/UDP connects, busiest minute $permin non-DNS connects, ports: $ports; UDP sockets $dgram; CMs: $cms"
ok=0
grep -q "Success! App '1007' fully installed" "$W"/out*.txt && [ "${size:-0}" -gt 50 ] && ok=1
[ $ok = 1 ] || { tail -20 "$W"/home/Steam/logs/stderr.txt 2>/dev/null; tail -5 "$W"/home/Steam/logs/bootstrap_log.txt 2>/dev/null; }
echo "=== SUMMARY ==="
if [ $ok = 1 ]; then echo "STEAM $MODE: OK (app 1007 installed, ${size} MB, $((t1 - t0)) s, $n runs; busiest minute $permin connects)"
else echo "STEAM $MODE: FAIL (exit $rc after $n runs, ${size:-0} MB, $((t1 - t0)) s)"; exit 1; fi
