#!/bin/sh
# Item PKG-SWEEP: installs and tries one line of packages.txt. The same file runs in the page's Linux and in a native Alpine
# container (tests/pkg-sweep.mjs), always in a clean Alpine root, so InkShell's WebAssembly stubs and wrappers are not in reach.
#   sweep.sh root MIRROR     guest only: make the clean root /sw (apk --root), with /proc, /sys, /dev, /dev/pts and the network
#   sweep.sh guest N [TMO]   guest only: line N in /sw, then stop what it left running and remove the packages
#   sweep.sh one N [TMO]     line N here
# output of one: "PSW N install-rc install-s test-rc test-s match free-MB cpu-s", then evidence lines "EV ..." (cpu-s = busy time of the
# whole machine during the test: on a timeout, near the test's seconds = too slow, near 0 = stuck)
D=$(dirname "$0"); A=/sbin/apk; [ -x $A ] || A=/usr/sbin/apk
now() { read -r up _ < /proc/uptime; echo "$up"; }
since() { awk -v a="$1" -v b="$(now)" 'BEGIN { printf "%.1f", b - a }'; }
cpu() { awk '/^cpu / { printf "%d", $2 + $3 + $4 + $7 + $8 }' /proc/stat; }
ev() { tr -d '\r\033\000' | tr -c '\n\t -~' '?' | grep -v '^[[:space:]]*$' | tail -n "$2" | cut -c1-220 | sed "s/^/EV $1 /"; }

case $1 in
web|tty) echo "a helper, see lib.sh"; exit 1 ;;
root)
  R=/sw; mkdir -p $R; mount -o bind $R $R; mkdir -p $R/etc/apk $R/proc $R/sys $R/dev $R/sweep $R/root
  printf '%s/main\n%s/community\n' "$2" "$2" > $R/etc/apk/repositories
  cp -r /etc/apk/keys $R/etc/apk/; cp /etc/resolv.conf $R/etc/; cp /etc/hosts $R/etc/ 2>/dev/null
  mount -t proc proc $R/proc; mount -t sysfs sysfs $R/sys; mount -o bind /dev $R/dev; mkdir -p $R/dev/pts $R/dev/shm
  mount -o bind /dev/pts $R/dev/pts; mount -t tmpfs tmpfs $R/dev/shm
  for i in 1 2 3; do $A add -q --root $R --initdb alpine-base busybox-extras util-linux-misc > /tmp/root.log 2>&1 && break; done
  cp "$D"/* $R/sweep/; tail -3 /tmp/root.log
  chroot $R /bin/busybox id > /dev/null && chroot $R /sbin/apk --version && echo "PSWROOT ok $(uname -mr) cpus $(nproc) mem $(awk '/MemTotal/ { printf "%d", $2 / 1024 }' /proc/meminfo) MB $(df -m $R | tail -1 | awk '{ print $4 }') MB free" ;;
guest)
  dmesg > /tmp/dm0 2>/dev/null
  chroot /sw /usr/bin/env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C.UTF-8 TERM=xterm USER=root ITMO="${ITMO:-900}" sh /sweep/sweep.sh one "$2" "$3"
  dmesg 2>/dev/null | tail -n +$(($(wc -l < /tmp/dm0) + 1)) | tail -n 6 | ev kernel 6
  for p in /proc/[0-9]*; do [ "$(readlink "$p/root" 2>/dev/null)" = /sw ] && kill -9 "${p#/proc/}" 2>/dev/null; done
  chroot /sw /sbin/apk del -q .sweep > /dev/null 2>&1; rm -rf /sw/tmp/* /sw/root/.[a-z]* ;;
one)
  L=$(grep -v '^#' "$D/packages.txt" | sed -n "$2p"); TMO=${3:-300}
  IFS='|' read -r _ pk want cmd <<X
$L
X
  rm -rf /tmp/t; mkdir -p /tmp/t; t=$(now)
  timeout -k 5 "${ITMO:-900}" apk add --no-interactive --no-progress -t .sweep $pk > /tmp/i.log 2>&1; irc=$?; is=$(since "$t")
  [ $irc = 0 ] || { echo "PSW $2 $irc $is - - - $(df -m /tmp | tail -1 | awk '{ print $4 }')"; ev apk 6 < /tmp/i.log; exit; }
  printf '. %s/lib.sh\n%s\n' "$D" "$cmd" > /tmp/cmd.sh; t=$(now); c=$(cpu); rm -f /tmp/ps.log
  (sleep $((TMO - 20)); for p in /proc/[0-9]*; do [ -s $p/cmdline ] && echo "$(tr '\000' ' ' < $p/cmdline | cut -c1-60) [$(awk '/^State/ { print $2 }' $p/status) $(cat $p/wchan 2>/dev/null)]"; done | grep -vE 'sweep.sh|cmd.sh|^sleep |^(awk|tr|cut) |init' | tail -n 5 > /tmp/ps.log) > /dev/null 2>&1 & w=$!
  (cd /tmp/t && exec timeout -k 5 "$TMO" sh -o pipefail /tmp/cmd.sh) > /tmp/o.log 2>&1 < /dev/null; rc=$?; ts=$(since "$t"); c=$((($(cpu) - c) / 100))
  kill $w 2>/dev/null; case $rc in 124|137|143) ;; *) rm -f /tmp/ps.log ;; esac
  m=no; grep -aqF -- "$want" /tmp/o.log && m=yes
  echo "PSW $2 0 $is $rc $ts $m $(df -m /tmp | tail -1 | awk '{ print $4 }') $c"
  [ $rc$m = 0yes ] || { ev out 8 < /tmp/o.log; grep -aiE 'error|warn' /tmp/i.log | ev apk 2; [ -s /tmp/ps.log ] && ev running 5 < /tmp/ps.log; } ;;
esac
