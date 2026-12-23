# EXEC-SELF, in the guest: a big program started from bash under another name, alone and by Claude Code itself.
# usage: sh guest.sh FOLDER   (the mounted kit). Its files cannot be started as they are (no x bit), so a layer on top holds
# only the new mode (metacopy) and the 475 MB stay outside the disk.
K=/root/kit; C=$K/claude; mkdir -p $K /root/s /data/kit-up /data/kit-work
mount -t overlay overlay -o "lowerdir=$1,upperdir=/data/kit-up,workdir=/data/kit-work,metacopy=on" $K && chmod +x $K/claude $K/bun
cd /root/s && tar xf $K/kit.tar; du -sm /data/kit-up; df -m / | tail -n 1
apk add --allow-untrusted --no-network apk/*.apk > /root/apk.log 2>&1 || tail -3 /root/apk.log
if [ -s bash.wasm ]; then
  # the page installs the catalog's bash by itself soon after the start (inksoc-preinstall), over this one: mark it as done, wait, remove
  DB=/var/lib/inksoc-wasm; mkdir -p $DB; echo bash >> $DB/.preinstalled
  while pgrep -f inksoc-preinstall > /dev/null; do sleep 1; done
  [ -f $DB/bash ] && apk del bash > /dev/null 2>&1
  rm -f /bin/bash; cp bash.wasm /bin/bash && chmod 755 /bin/bash
else apk add bash 2>&1 | tail -1; fi
echo "BASH $(readlink -f /bin/bash) $(wc -c < /bin/bash) $(head -c 4 /bin/bash | od -An -tx1 | tr -d ' ')"
printf 'abc\nxyz\n' > /root/f
free -m | sed -n '2,3p'; cat /proc/swaps | tail -n +2
$C --version
way() { # way NAME SCRIPT EXPECTED: 15 starts, how many gave the expected line
  good=0; : > /root/err
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    [ "$(/bin/bash -c "$2" 2>> /root/err | tail -n 1)" = "$3" ] && good=$((good + 1))
  done
  echo "WAY $1: $good of 15 $(sort /root/err | uniq -c | head -3 | tr '\n' ';')"
}
way direct "$C -v | cut -c1-2" "2."
way renamed "exec -a ugrep $C -n abc /root/f" "1:abc"
way subshell "(exec -a ugrep $C -n abc /root/f)" "1:abc"
way pipe "cat /root/f | (exec -a ugrep $C abc)" "abc"
way find "(exec -a bfs $C /root/f -maxdepth 0)" "/root/f"
way status "(exec -a x sh -c 'exit 7'); echo \$?" "7"
way redirect "(exec -a x sh -c 'echo to-file' > /root/out); cat /root/out" "to-file"
way missing "(exec /nosuch) 2> /dev/null; echo \$?" "127"
($K/bun run /root/s/mock.js > /root/mock.log 2>&1 &)
sleep 8; cat /root/mock.log
export ANTHROPIC_BASE_URL=http://127.0.0.1:8099 ANTHROPIC_API_KEY=dummy SHELL=/bin/bash
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1
T=$(date +%s)
timeout 200 $C --debug-file /root/debug.log -p go --allowedTools Bash > /root/claude.log 2>&1
echo "claude rc $? in $(($(date +%s) - T)) s"; tail -n 3 /root/claude.log
[ -s /root/result.txt ] || { tail -n 25 /root/debug.log; ps -o pid,ppid,args | tail -n 25; }
count() { grep -so "$1" /root/result.txt | wc -l; }
echo "TOOL lines $(count '1:abc') $(count 'xyz') $(count 'n/root/f')"
echo "TOOL not implemented: $(grep -so 'not implemented' /root/result.txt | wc -l)"
head -c 1500 /root/result.txt 2> /dev/null; echo
[ ! -s /root/s/bash.wasm ] || cmp /root/s/bash.wasm /bin/bash || echo "BASH replaced during the test"
dmesg | tail -n 4
echo EXEC-SELF-"END"
