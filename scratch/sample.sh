D=$1; mp=0; mt=0; mr=0; mn=""
for i in $(seq 1 400); do
  ps=""; for p in /proc/[0-9]*; do [ "$(readlink $p/root 2>/dev/null)" = "$D/root" ] && ps="$ps ${p#/proc/}"; done
  n=$(echo $ps | wc -w); [ $n -eq 0 ] && [ $i -gt 10 ] && break
  t=0; r=0; names=""
  for p in $ps; do t=$((t+$(ls /proc/$p/task 2>/dev/null | wc -l))); x=$(awk '/VmRSS/{print $2}' /proc/$p/status 2>/dev/null); r=$((r+${x:-0})); names="$names $(cat /proc/$p/comm 2>/dev/null)"; done
  [ $n -gt $mp ] && mp=$n && mn="$names"; [ $t -gt $mt ] && mt=$t; [ $r -gt $mr ] && mr=$r; sleep 0.1
done
echo "max processes $mp, max threads $mt, max RSS sum $((mr/1024)) MB, ~$((i/10)) s"; echo "$mn" | tr ' ' '\n' | grep . | sort | uniq -c | sort -rn
