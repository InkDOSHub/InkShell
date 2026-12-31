cd /tmp; x86run /tmp/busybox sleep 5 & P=$!; sleep 1; kill -TERM $P; sleep 0.3; ps -o pid,ppid,stat,args | grep -v grep | grep -E "inkwasi|sleep"; ls -l /proc/$P/fd 2>&1 | head; wait $P; echo rc=$?
