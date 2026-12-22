# The overlay fixes APK-OPTS, KEEP-FILE, WGET-KEEP, BENCH-STOP and PING-ARGS inside the guest (tests/overlay-guest.mjs runs it).
# The details are in tests/{apk-opts,keep-file,wget-keep,bench-stop,ping-args}.mjs; here: the same scripts under Alpine's BusyBox, the WebAssembly programs and this kernel.
ck() { if [ "$2" = "$3" ]; then echo "OK   $1"; else echo "FAIL $1 -> $(printf %s "$2" | tr '\n' '|' | cut -c1-200) (want $3)"; fi; }
mkdir -p /tmp/w && cd /tmp/w || exit 1
B=/usr/local/bin/sort
apk add -s sort > o 2>&1; ck "apk add -s: nothing installed" "$? $([ -e $B ] && echo there)" "0 "
apk info -e sort > /dev/null 2>&1; ck "apk info -e, not installed: exit 1" $? 1
apk add sort > /dev/null 2>&1; ck "apk add" "$? $([ -x $B ] && echo there)" "0 there"
ck "apk info -e, installed" "$(apk info -e sort 2>/dev/null)" sort
apk del -s sort > /dev/null 2>&1; ck "apk del -s: still there" "$([ -x $B ] && echo there)" there

p='<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>n</key><integer>3</integer><key>d</key><dict><key>k</key><string>v</string></dict></dict></plist>'
printf '%s\n' "$p" > a.plist; h=$(md5sum < a.plist)
plutil -convert json a.plist -o b.json > /dev/null 2>&1; ck "plutil IN -o OUT: the input is not touched" "$(md5sum < a.plist)" "$h"
printf '<b>x</b>\n' > t.html; textutil -convert txt -output t.html t.html > /dev/null 2>&1; ck "textutil with one file as input and output: not empty" "$([ -s t.html ] && echo data)" data

# a web server on BusyBox nc: /drop is cut after 100000 bytes of 300000 at each answer; Range works; every answer closes
i=0; while [ $i -lt 30000 ]; do printf '%09d\n' $i; i=$((i + 1)); done > data; h=$(md5sum < data)
cat > srv <<'X'
#!/bin/busybox sh
read -r m u v; a=0; while read -r k x; do x=${x%?}; case $k in Range:|range:) a=${x#bytes=}; a=${a%-} ;; ''|?) break ;; esac; done
case $u in *404*) printf 'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'; exit ;; esac
[ "$m" = HEAD ] && { printf 'HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n'; exit; }
if [ "$a" -gt 0 ]; then printf 'HTTP/1.1 206 Partial Content\r\nContent-Range: bytes %d-299999/300000\r\n' "$a"; else printf 'HTTP/1.1 200 OK\r\n'; fi
printf 'Content-Length: %d\r\nConnection: close\r\n\r\n' $((300000 - a))
case $u in *drop*) tail -c +$((a + 1)) /tmp/w/data | head -c 100000 ;; *) tail -c +$((a + 1)) /tmp/w/data ;; esac
X
chmod +x srv; busybox nc -lk -p 80 -e /tmp/w/srv > /dev/null 2>&1 & np=$!
sleep 1; U=http://127.0.0.1; export INKSOC_RETRY_WAIT=0
wget -qO d1 $U/drop1 2>/dev/null; ck "wget -qO FILE, dropped twice: whole" "$? $(md5sum < d1)" "0 $h"
echo old > ok1; wget $U/ok1 > /dev/null 2>&1; ck "wget URL, an older file has the name: unchanged, an error" "$? $(cat ok1)" "1 old"
echo old > ok2; ck "wget -qO- URL: every byte once" "$(wget -qO- $U/ok2 | md5sum)" "$h"
echo old > e; ck "wget -O over an old file, 404: no 'connection dropped'" "$(wget -O e $U/404 2>&1 | grep -c dropped)" 0
o=$(ping 127.0.0.1 -c 3 -i 0.3 2>/dev/null); ck "ping HOST -c 3, a server that closes after each answer" "$? $(echo "$o" | grep -o '3 received')" "0 3 received"
s=$(cut -d. -f1 /proc/uptime); ping -w 2 -i 9 127.0.0.1 > /dev/null 2>&1; e=$(cut -d. -f1 /proc/uptime); ck "ping -w 2: ends in time" "$([ $((e - s)) -le 4 ] && echo yes)" yes
kill $np

export BENCH_INSTALL=0 XBENCH_INSTALL=0
for sig in INT HUP; do for b in bench xbench; do
  timeout -s $sig 4 $b > /dev/null 2>&1; sleep 1; ck "$b, SIG$sig: nothing left in /tmp" "$(ls -d /tmp/$b.* 2>/dev/null)" ""
done; done
ck "memtest 0.05G" "$(memtest 0.05G 2>&1 | grep -o 'memtest OK: 51 MB')" "memtest OK: 51 MB"
(sleep 3; pkill -HUP -f 'bin/memtest') & memtest 600M > /dev/null 2>&1; sleep 1; ck "memtest, SIGHUP: the memory is free again" "$(ls /run/memtest)" ""
echo "INFO took $(cut -d. -f1 /proc/uptime) s"
echo DONE
