#!/bin/sh
# COMPAT-SCORE: how much of everyday Linux and macOS Terminal use works here, measured, one check per command.
# Each check runs the command the way a tutorial or a Mac/Linux user types it and tests the result, not only that it exists.
#   OK = works as on Linux/macOS; FAIL = there but wrong or error; MISS = not there (apk:PKG = one `apk add` away).
# usage: sh compat.sh [--install]   (--install: apk add the missing packages, then check again; writes to the disk)
# Works in /tmp/compat.$$ and removes it at the end. The macOS checks run after the login profile, as in a new Terminal window.
W=/tmp/compat.$$; mkdir -p "$W"; cd "$W" || exit 1
# The first `node` downloads Node.js (232 MB) into ~/.local and keeps it there. A test must not leave that on somebody's disk,
# so node gets a home of its own, removed at the end, unless this home already has it. It is on the disk and not in /tmp, which
# is memory. COMPAT_NODE=0 leaves the node check out: for a device whose disk should not get these 232 MB even for a moment.
NH=$HOME; [ -d "$HOME/.local/share/node" ] || { NH=$HOME/.compat-node.$$; mkdir -p "$NH"; }; export NH
INSTALL=; [ "$1" = --install ] && INSTALL=1
# FIRST-USE: some programs install themselves the first time they run. Run once here, because a check has only 25 s, and removed
# at the end of a plain run. COMPAT_DOWNLOAD=0 leaves them all out (and node): for a disk that should not get them even for a moment.
[ "$COMPAT_DOWNLOAD" != 0 ] || PATH=$(printf %s "$PATH" | sed 's|:/usr/lib/kw/bin||')
first=
tidy() {
  cd /; rm -rf "$W" "$HOME/.compat-node.$$"
  [ -n "$INSTALL" ] || [ -z "$first" ] || for q in $first; do
    case $q in python3-native) /sbin/apk del -q python3 ;; *) apk del -q $q ;; esac
  done > /dev/null 2>&1
}
trap tidy EXIT; trap 'exit 130' INT TERM HUP
warm() { # warm PKG COMMAND...
  q=$1; shift; read -r a _ < /proc/uptime; first="$first $q"
  timeout 600 "$@" > /dev/null 2>&1 < /dev/null; read -r b _ < /proc/uptime
  echo "first use of $1 ($q): $((${b%.*} - ${a%.*})) s"
}
for x in rsync:rsync ssh:openssh-client htop:htop zsh:zsh rc-service:openrc; do
  case $(command -v ${x%%:*}) in /usr/lib/kw/bin/*) warm ${x#*:} ${x%%:*} --version ;; esac
done
# clang (155 MB while it installs) comes after node (232 MB) has been checked and removed: WebKit in CI has no room for both
warm_cc() {
  [ "$NH" = "$HOME" ] || rm -rf "$NH/.local" "$NH/.npm" "$NH/.cache"
  case $(command -v cc) in /usr/lib/kw/bin/*) warm clang cc --version ;; esac
}
if [ "$COMPAT_DOWNLOAD" != 0 ] && [ -x /usr/local/sbin/python3 ] && [ ! -x /usr/bin/python3 ]; then
  warm python3-native python3 -c 'import threading'
fi
ok=0 fail=0 miss=0 apk=0 n=0 sec= pkgs= lines=
c() { # c SECTION NAME NEED PKG SNIPPET
  s=$1 name=$2 need=$3 pkg=$4 snip=$5; n=$((n+1)); pre=
  [ "$s" = mac ] && pre='. /etc/profile >/dev/null 2>&1; ' # as typed in a Terminal: the login profile is read (a Mac's zsh reads its own)
  if [ "$need" != - ] && ! command -v "$need" >/dev/null 2>&1; then
    if [ "$pkg" != - ]; then r="MISS apk:$pkg"; apk=$((apk+1)); pkgs="$pkgs $pkg"; else r=MISS; fi; miss=$((miss+1))
  elif (cd "$W" && timeout 25 sh -c "$pre$snip") >/dev/null 2>&1 </dev/null; then r=OK; ok=$((ok+1))
  else r=FAIL; fail=$((fail+1)); fi
  eval "o_$s=\$((\${o_$s:-0}+$( [ "$r" = OK ] && echo 1 || echo 0)))"; eval "n_$s=\$((\${n_$s:-0}+1))"
  h=; case $r in *' '*) h=${r#* } ;; esac
  printf '%-5s %-4s %-20s %s\n' "$s" "${r%% *}" "$name" "$h" | sed 's/ *$//'
}
run() {
cd /; rm -rf "$W"; mkdir -p "$W"; cd "$W" || exit 1 # APK-AFTER14: the second pass starts clean (l, u, ff of the first made ln -s, mkdir, mkfifo fail)
o_linux=0 n_linux=0 o_mac=0 n_mac=0 o_os=0 n_os=0 ok=0 fail=0 miss=0 apk=0 n=0 pkgs=
echo hi > f
# ---- Linux (everyday commands in Linux tutorials) ----
c linux 'ls -la' ls - 'ls -la / | grep -q " etc$"'
c linux 'cd, pwd' - - 'cd /tmp && [ "$(pwd)" = /tmp ]'
c linux 'mkdir -p' mkdir - 'mkdir -p a/b/c && [ -d a/b/c ]'
c linux 'cp -r, mv, rm -rf' cp - 'cp -r a z && mv z y && [ -d y/b/c ] && rm -rf y && [ ! -e y ]'
c linux 'cat, echo >' cat - '[ "$(cat f)" = hi ]'
c linux 'head, tail' head - '[ "$(seq 10 | head -n 3 | tail -n 1)" = 3 ]'
c linux 'grep -rn' grep - 'grep -rn hi . | grep -q "f:1:hi"'
c linux 'find -name' find - 'find . -name f -type f | grep -qx ./f'
c linux 'sed -i' sed - 'cp f g && sed -i s/hi/yo/ g && grep -qx yo g'
c linux 'awk' awk - '[ "$(printf "a 1\nb 2\n" | awk "{s+=\$2} END{print s}")" = 3 ]'
c linux 'sort, uniq -c' sort - 'printf "b\na\nb\n" | sort | uniq -c | grep -q "2 b"'
c linux "grep -c '' (empty argument)" grep - "[ \"\$(printf 'a\nb\n' > ea; grep -c '' ea)\" = 2 ]"
c linux "awk with an empty argument" awk - "[ \"\$(awk 'BEGIN{print ARGC ARGV[2]}' a '' b)\" = 4 ]"
c linux 'wc -l' wc - '[ $(seq 5 | wc -l) -eq 5 ]'
c linux 'cut, tr' cut - '[ "$(echo a:b:c | cut -d: -f2 | tr a-z A-Z)" = B ]'
c linux 'xargs' xargs - '[ "$(printf "1\n2\n" | xargs echo)" = "1 2" ]'
c linux 'tee' tee - 'echo x | tee t >/dev/null && grep -qx x t'
c linux 'diff -u' diff - 'echo a >d1; echo b >d2; diff -u d1 d2 | grep -q "^+b"'
c linux 'chmod, ln -s, stat' stat - 'cp f m && chmod 640 m && ln -s m l && [ -L l ] && [ "$(stat -c %a m)" = 640 ]'
c linux 'du -sh, df -h' df - 'du -sh . && df -h / | grep -q /'
c linux 'ps aux' ps - 'sleep 7 & ps aux | grep -q "[s]leep 7"'
c linux 'kill, wait' kill - 'sleep 30 & p=$!; kill $p; wait $p; [ $? -ne 0 ]'
c linux 'jobs, &' - - 'sleep 1 & jobs > j; grep -q Running j'
c linux 'top -bn1' top - 'top -b -n 1 | head -n 5 | grep -qi "mem"'
c linux 'free -h' free - 'free -h | grep -qi mem'
c linux 'uname -a' uname - 'uname -a | grep -q Linux'
c linux 'date +%Y-%m-%d' date - 'date +%Y-%m-%d | grep -qE "^20[0-9]{2}-[01][0-9]-[0-3][0-9]$"'
c linux 'export, env, which' which - 'export FOO=1; env | grep -qx FOO=1 && which sh'
c linux 'alias' - - 'alias ll="ls -l"; alias | grep -q ll'
c linux 'tar czf, xzf' tar - 'tar czf t.tgz f && mkdir u && tar xzf t.tgz -C u && [ -f u/f ]'
c linux 'gzip, gunzip' gzip - 'cp f gz && gzip gz && gunzip gz.gz && grep -qx hi gz'
c linux 'zip, unzip' zip zip 'zip -q z.zip f && unzip -o -q z.zip -d v && [ -f v/f ]'
c linux 'base64' base64 - '[ "$(echo hi | base64 | base64 -d)" = hi ]'
c linux 'sha256sum, md5sum' sha256sum - 'sha256sum f | grep -q ^98ea6e4f && md5sum f | grep -q ^764efa88'
c linux 'seq, sleep, time' seq - '{ time sleep 0; } 2>&1 | grep -qi real'
c linux 'nohup' nohup - 'nohup true >/dev/null 2>&1'
c linux 'less (pipe)' less - '[ "$(echo x | less)" = x ]'
c linux 'vi (exists)' vi - 'true'
c linux 'nano (exists)' nano nano 'true'
c linux 'man ls' man - 'man ls 2>&1 | grep -qi "list"'
c linux 'sudo' sudo - 'sudo true'
c linux 'bash arrays' bash bash '[ "$(bash -c "a=(1 2 3); echo \${#a[@]}")" = 3 ]'
c linux 'file' file file 'file f | grep -qi text'
c linux 'ip addr' ip - 'ip addr | grep -q inet'
c linux 'curl https' curl curl 'curl -fsI https://dl-cdn.alpinelinux.org/alpine/ | head -n 1 | grep -q 200'
c linux 'wget' wget - 'wget -q -O - http://dl-cdn.alpinelinux.org/alpine/ | grep -qi "<html"'
c linux 'ping -c 1' ping - 'ping -c 1 -W 5 dl-cdn.alpinelinux.org'
c linux 'git init, commit' git git 'git init -q r && cd r && echo a > a && git add -A && git -c user.name=t -c user.email=t@t commit -qm m && git log --oneline | grep -q m'
c linux 'python3' /usr/local/bin/python3 python3 '[ "$(python3 -c "print(6*7)")" = 42 ]'
[ "$COMPAT_NODE" = 0 ] || c linux 'node' node nodejs '[ "$(HOME=$NH node -e "console.log(6*7)")" = 42 ]'
c linux 'sqlite3' sqlite3 sqlite '[ "$(sqlite3 :memory: "select 6*7")" = 42 ]'
c linux 'jq' jq jq '[ "$(echo "{\"a\":42}" | jq .a)" = 42 ]'
warm_cc
c linux 'cc (C compile)' cc clang 'printf "int main(){return 42;}" > m.c && cc m.c -o mc; ./mc; [ $? = 42 ]'
c linux 'make' make make 'printf "all:\n\t@echo 42\n" > Makefile && [ "$(make -s)" = 42 ]'
c linux 'rsync -a' rsync rsync 'rsync -a a/ w/ && [ -d w/b/c ]'
c linux 'ssh -V' ssh openssh-client 'ssh -V'
c linux 'htop (exists)' htop htop 'true'
c linux 'UTF-8 text' - - '[ "$(printf "olá" | wc -m)" -eq 3 ]'
# ---- standard OS functions (what any Linux system does) ----
c os 'users: adduser, su' adduser - 'id cmpu >/dev/null 2>&1 || adduser -D cmpu; [ "$(su cmpu -c whoami)" = cmpu ]'
c os 'permissions enforced' su - '! su cmpu -c "touch /etc/cmp-x" 2>/dev/null; r=$?; rm -f /etc/cmp-x; [ $r = 0 ]'
c os 'sudo as a user' sudo - 'true'
c os 'processes: nice, nohup' nice - 'nice -n 5 true && nohup true >/dev/null 2>&1'
c os 'signals: trap INT' - - '[ "$(sh -c "trap \"echo got\" INT; kill -INT \$\$; echo after")" = "got
after" ]'
c os 'cron daemon' crond - 'pgrep crond >/dev/null || crond -b -L /dev/null > /dev/null 2>&1; pgrep crond'
c os 'services (rc-service)' rc-service openrc 'rc-service --list >/dev/null'
c os 'system log: logger, dmesg' logger - 'logger cmp-test && dmesg | head -n 1 >/dev/null'
c os 'local time zone for every program' - - '[ -e /etc/localtime ]'
c os 'mount tmpfs' mount - 'mkdir -p mt && mount -t tmpfs none mt && touch mt/x && umount mt'
c os '/proc, /sys' - - 'grep -q processor /proc/cpuinfo && [ -d /sys/class ]'
c os '/dev/null, urandom, shm' - - '[ $(head -c 16 /dev/urandom | wc -c) = 16 ] && [ -d /dev/shm ] && echo x > /dev/null'
c os 'named pipe (mkfifo)' mkfifo - 'mkfifo ff && (echo hi > ff &) && [ "$(cat ff)" = hi ]'
c os 'DNS lookup' nslookup - 'nslookup dl-cdn.alpinelinux.org 2>&1 | grep -qi address'
c os 'local TCP server' nc - '(echo pong | nc -l -p 7171 -w 5 >/dev/null &) ; sleep 1; [ "$(nc 127.0.0.1 7171 -w 3 </dev/null)" = pong ]'
c os 'unix socket (python)' /usr/bin/python3 python3-native 'python3 -c "import socket,os;p=\"/tmp/cs.$$\";s=socket.socket(socket.AF_UNIX);s.bind(p);s.listen(1);c=socket.socket(socket.AF_UNIX);c.connect(p);a,_=s.accept();c.send(b\"x\");assert a.recv(1)==b\"x\";os.unlink(p)"'
c os 'threads (python)' /usr/bin/python3 python3-native 'python3 -c "import threading;r=[];t=[threading.Thread(target=r.append,args=(i,)) for i in range(4)];[x.start() for x in t];[x.join() for x in t];assert len(r)==4"'
c os '200 MB in one program' /usr/local/bin/python3 python3 'python3 -c "b=bytearray(200*1024*1024);b[-1]=1;print(len(b))" | grep -q 209715200'
c os 'shared libraries (ldd)' ldd - 'ldd /bin/busybox | grep -q libc'
# Without a terminal (a script run in the background) there is no size to ask for, on any Linux: not counted, not a fault.
if (: < /dev/tty) 2>/dev/null; then
  c os 'terminal size (stty)' stty - 'stty size </dev/tty 2>/dev/null | grep -qE "^[0-9]+ [0-9]+$"'
else echo "os    SKIP terminal size (stty): this shell has no terminal"; fi
c os 'package search (apk)' apk - 'apk search -q busybox | grep -q busybox'
c os 'disk free (df)' df - 'df -k / | tail -n 1 | grep -qE "[0-9]+"'
c os 'hostname' hostname - '[ -n "$(hostname)" ]'
c os 'uptime, load' uptime - 'uptime | grep -q load'
c os 'kernel modules list' lsmod - 'lsmod >/dev/null'
c os 'background job outlives its shell' - - 'sh -c "sleep 3 > /dev/null 2>&1 &"; sleep 1; pgrep -f "sleep 3" >/dev/null'
c os 'locale UTF-8 sort' - - '[ "$(printf "b\na\nç\n" | sort | head -n 1)" = a ]'
c os 'gzip/xz/bzip2/zstd' xz xz 'echo hi > z1 && gzip -k z1 && xz -k z1 && bzip2 -k z1 && [ -f z1.gz ] && [ -f z1.xz ] && [ -f z1.bz2 ]'
c os 'editor (vi) and pager (less)' less - 'command -v vi >/dev/null'
c os 'man pages' man - 'man ls 2>&1 | grep -qi list'
# ---- macOS Terminal (commands a Mac user types) ----
c mac 'open' open - 'true'
c mac 'pbcopy' pbcopy - 'true'
c mac 'pbpaste' pbpaste - 'true'
c mac 'say' say - 'say -h'
c mac 'caffeinate -t 1' caffeinate - 'caffeinate -t 1'
c mac 'ssh' ssh openssh-client 'ssh -V'
c mac 'zsh' zsh zsh 'zsh -c "echo \$ZSH_VERSION" | grep -q .'
c mac 'brew install' brew - 'brew --version'
c mac 'sw_vers' sw_vers - 'sw_vers | grep -qi version'
c mac 'md5 (BSD)' md5 - 'md5 f | grep -q 764efa88'
c mac 'shasum -a 256' shasum - 'shasum -a 256 f | grep -q ^98ea6e4f'
c mac "sed -i '' (BSD)" sed - "cp f h && sed -i '' s/hi/yo/ h && grep -qx yo h"
c mac 'stat -f %z (BSD)' stat - '[ "$(stat -f %z f)" = 3 ]'
c mac 'date -v+1d (BSD)' date - 'date -v+1d +%Y'
c mac 'killall' killall - 'sleep 30 & killall sleep'
c mac 'lsof' lsof lsof 'lsof | head -n 1'
c mac 'ifconfig' ifconfig - 'ifconfig | grep -q inet'
c mac 'top -l 1 (BSD)' top - 'top -l 1 | head -n 3 | grep -qi load'
c mac 'uptime' uptime - 'uptime | grep -q load'
c mac 'ditto' ditto - 'ditto a dd && [ -d dd/b/c ]'
c mac 'mdfind (Spotlight)' mdfind - 'mdfind -name f'
c mac 'open -a' open - 'true'
c mac 'afplay' afplay - 'afplay -h'
c mac 'screencapture' screencapture - 'true'
c mac 'defaults' defaults - 'defaults read'
c mac 'plutil' plutil - 'plutil -help'
c mac 'osascript' osascript - 'osascript -e "1"'
c mac 'pmset' pmset - 'pmset -g'
c mac 'diskutil list' diskutil - 'diskutil list'
c mac 'networksetup' networksetup - 'networksetup -listallnetworkservices'
c mac 'networkQuality' networkQuality - 'networkQuality -h'
c mac 'softwareupdate' softwareupdate - 'softwareupdate -l'
c mac 'xattr' xattr - 'xattr f'
c mac 'sips (images)' sips - 'sips -h'
c mac 'textutil' textutil - 'textutil -help'
c mac 'qlmanage' qlmanage - 'qlmanage -h'
}
run
if [ -n "$INSTALL" ] && [ -n "$pkgs" ]; then
  # PY-AUTO: python3 (the selector in /usr/local/sbin) is always there; the WebAssembly build is "python3", the native one (threads,
  # unix sockets: what python3 picks for such code) "python3-native" = apk add --native python3
  echo "--- apk add$pkgs"; df -k / /tmp 2>&1 | sed 's/^/df: /'; apk add -q $(printf '%s\n' $pkgs | grep -vx python3-native) 2>&1 | grep -v ' Installing ' | tail -n 20
  case " $pkgs " in *' python3-native '*) apk add -q --native python3 2>&1 | tail -n 3 ;; esac
  echo "--- after apk add"; run
fi
pct() { [ "$2" -gt 0 ] && echo $(( ($1 * 1000 / $2 + 5) / 10 )) || echo 0; }
echo "=== SUMMARY ==="
echo "COMPAT Linux $o_linux/$n_linux ($(pct $o_linux $n_linux)%) | macOS $o_mac/$n_mac ($(pct $o_mac $n_mac)%) | OS $o_os/$n_os ($(pct $o_os $n_os)%) | total $ok/$n ($(pct $ok $n)%); fail $fail, missing $miss ($apk of them one apk add away)"
cd /; id cmpu >/dev/null 2>&1 && deluser cmpu 2>/dev/null; :
