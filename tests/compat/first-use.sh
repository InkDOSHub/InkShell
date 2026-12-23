#!/bin/sh
# FIRST-USE: a program that is not there yet installs itself when a script runs it, and does its work at once.
# Run by tests/compat-score.mjs with GUEST=tests/compat/first-use.sh, right after the start of a new page.
ok=0 bad=0
is() { if [ "$2" = "$3" ]; then ok=$((ok+1)); echo "OK   $1"; else bad=$((bad+1)); echo "FAIL $1: got '$2', want '$3'"; fi; }
D=/tmp/first-use.$$; mkdir $D; cd $D || exit 1
mkdir a; echo hi > a/f
rsync -a a/ b/ 2> err; is 'rsync copies at its first use' "$(cat b/f 2>&1)" hi
is 'one line says what is installed' "$(grep -c 'first use, installing' err)" 1
is 'the second use says nothing' "$(rsync -a a/ c/ 2>&1; cat c/f)" hi
printf '#include <stdio.h>\nint main(){puts("ran");return 7;}\n' > m.c
(cc m.c -o p1 & cc m.c -o p2 & cc m.c -o p3 & wait) 2> err
is 'three cc at once: three programs' "$(for p in p1 p2 p3; do ./$p; done 2>&1 | tr '\n' ' ')" 'ran ran ran '
is 'three cc at once: one install' "$(grep -c 'first use, installing' err)" 1
hint() { printf "$2" > n.c; is "cc, $1: the error says to use gcc" "$(cc n.c -o n 2>&1 | grep -c 'Use gcc for those')" "$3"; }
hint fork '#include <unistd.h>\nint main(){return fork();}\n' 1
hint 'fork at the link' 'int fork(void);\nint main(){return fork();}\n' 1
hint socket '#include <sys/socket.h>\nint main(){return socket(1,1,0);}\n' 1
hint 'a missing header' '#include <netdb.h>\nint main(){return 0;}\n' 1
hint 'another mistake (no advice)' 'int main(){return forks;}\n' 0
is 'the lock file is gone' "$(ls /run/first-use.lock /tmp/.first-use.* 2> /dev/null | wc -l)" 0
is 'exit status and arguments pass through' "$(zsh -c 'echo $2; exit 5' x 'a  b' 'c d' 2> /dev/null; echo $?)" 'c d
5'
is 'input passes through' "$(apk del -q zsh > /dev/null 2>&1; echo 'echo from input' | zsh 2> /dev/null)" 'from input'
apk del -q zsh > /dev/null 2>&1; mv /usr/local/bin/apk /usr/local/bin/apk.away
o=$(zsh -c 'echo no' 2>&1); is 'no install possible: status 127' $? 127
is 'no install possible: it says so' "$(echo "$o" | grep -c 'zsh: could not install it')" 1
mv /usr/local/bin/apk.away /usr/local/bin/apk
rc-service --version > /dev/null 2>&1; is 'rc-service is there' "$(ls /sbin/rc-service 2>&1)" /sbin/rc-service
apk del -q openrc > /dev/null 2>&1; is 'apk del openrc removes it' "$(ls /sbin/rc-service 2> /dev/null | wc -l)" 0
i=0; while [ "$(cat /var/lib/inksoc-wasm/.preinstalled 2> /dev/null | wc -l)" -lt 10 ] && [ $i -lt 100 ]; do sleep 1; i=$((i+1)); done
is 'git, nano, jq... are still made ready in this session' "$(cat /var/lib/inksoc-wasm/.preinstalled 2> /dev/null | wc -l)" 10
cd /; rm -rf $D
echo "=== SUMMARY ==="; echo "FIRST-USE $ok of $((ok+bad))"
