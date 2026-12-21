#!/bin/sh
# VK-CTS runner for the guest (item VK-CTS, EXE-WEB proof 4): runs a deqp-vk case list on the engine's Vulkan (?vk=1),
# survives crashes (the case that kills deqp-vk is counted as Crash, a case that ends the run with DeviceLost keeps
# that status, and the run goes on with the cases left), and prints
# a summary. Rate = (Pass + warnings) / (all - NotSupported), as Khronos counts warnings as passes. Higher is better.
# usage: sh run-cts.sh [caselist]   (default: subset.txt next to this script); results in /tmp/vkcts/
D=$(cd "$(dirname "$0")" && pwd); L=${1:-$D/subset.txt}; W=/tmp/vkcts
trap '' HUP PIPE INT TERM # a lost WebGPU device cuts off the Vulkan program; the runner must live on
command -v setsid >/dev/null && SS=setsid || SS=
mkdir -p "$W"; rm -f "$W/summary.txt"; grep -v '^#' "$L" | grep . > "$W/todo.txt"; : > "$W/results.txt"
TOTAL=$(wc -l < "$W/todo.txt"); T0=$(cut -d' ' -f1 /proc/uptime); rounds=0
echo "VK-CTS: $TOTAL cases from $L"
while [ -s "$W/todo.txt" ]; do
  rounds=$((rounds + 1)); rm -f "$W/log.qpa"
  (cd "$D" && exec $SS timeout "${CTS_TIMEOUT:-7200}" ./deqp-vk --deqp-caselist-file="$W/todo.txt" --deqp-log-filename="$W/log.qpa" \
    --deqp-log-images=disable --deqp-log-shader-sources=disable --deqp-watchdog=enable > "$W/out.txt" 2>&1) &
  pid=$!; last=-1; still=0
  # stall watchdog: after a lost WebGPU device deqp-vk can block for good (CI run 50694521697 sat 4 h at case 571);
  # a round whose log has not grown for CTS_STALL seconds is killed, and its unfinished case counts as Crash
  while kill -0 $pid 2>/dev/null; do
    sleep 10; sz=$(wc -c < "$W/log.qpa" 2>/dev/null || echo 0)
    if [ "$sz" = "$last" ]; then still=$((still + 10)); else still=0; last=$sz; fi
    if [ $still -ge "${CTS_STALL:-180}" ]; then echo "  stalled ${still} s: killing the round"; pkill -KILL -f "deqp-vk --deqp-caselist-file=$W/todo.txt"; kill -KILL $pid 2>/dev/null; break; fi
  done
  wait $pid; rc=$?
  # finished cases of this round: "case status"
  awk '/^#beginTestCaseResult /{c=$2} /<Result StatusCode="/{ if (c != "") { s=$0; sub(/.*StatusCode="/, "", s); sub(/".*/, "", s); print c, s; c="" } }' \
    "$W/log.qpa" 2>/dev/null > "$W/round.txt"
  cat "$W/round.txt" >> "$W/results.txt"
  awk 'NR==FNR{d[$1]=1; next} !($1 in d)' "$W/round.txt" "$W/todo.txt" > "$W/left.txt"
  if [ -s "$W/left.txt" ]; then # deqp-vk stopped early
    bad=$(awk '/^#beginTestCaseResult /{c=$2} /^#endTestCaseResult|^#terminateTestCaseResult/{c=""} END{print c}' "$W/log.qpa" 2>/dev/null)
    [ -n "$bad" ] && grep -qx "$bad" "$W/left.txt" || bad=
    # CTS-CRASH: deqp-vk ends the run after a case's DeviceLost (terminate-on-device-lost): that case is closed with
    # status DeviceLost and no case is unfinished. Before, the next case (never run) was counted as Crash; now the run
    # goes on with the cases left. Only a round with no finished case and none unfinished blames its first case.
    if [ -z "$bad" ] && [ -s "$W/round.txt" ]; then
      echo "  stopped after $(tail -1 "$W/round.txt") (rc $rc): going on"; cp "$W/left.txt" "$W/todo.txt"
    else
      [ -n "$bad" ] || bad=$(head -1 "$W/left.txt")
      echo "$bad Crash" >> "$W/results.txt"; echo "  crash (rc $rc): $bad"
      cp "$W/out.txt" "$W/crash-$rounds.txt" # deqp-vk's own last lines say which case was running and why it stopped
      grep -vx "$bad" "$W/left.txt" > "$W/todo.txt"
    fi
  else : > "$W/todo.txt"; fi
  echo "  done $(wc -l < "$W/results.txt")/$TOTAL"
done
S=$(awk -v t0="$T0" -v t1="$(cut -d' ' -f1 /proc/uptime)" '{n[$2]++} END{
  p=n["Pass"]+n["QualityWarning"]+n["CompatibilityWarning"]; ns=n["NotSupported"]; all=NR; ran=all-ns
  printf "%d cases: %d pass, %d fail, %d crash, %d not supported, %d other; rate %.1f%% of supported; %d s",
    all, p, n["Fail"], n["Crash"], ns, all-p-n["Fail"]-n["Crash"]-ns, ran ? 100*p/ran : 0, t1-t0 }' "$W/results.txt")
{
echo "=== SUMMARY ==="
echo "VK-CTS $(cd "$D" && ./deqp-vk --help 2>/dev/null | grep -o 'vulkan-cts-[0-9.]*' | head -1): $S ($rounds deqp-vk runs)"
for g in api memory pipeline; do
  awk -v g="dEQP-VK.$g." 'index($1, g) == 1 {n[$2]++; a++} END{p=n["Pass"]+n["QualityWarning"]+n["CompatibilityWarning"]; r=a-n["NotSupported"];
    if (a) printf "  %-9s %5d cases, %5d pass, %4d fail, %3d crash, %5d not supported, %.1f%%\n", substr(g, 9), a, p, n["Fail"], n["Crash"], n["NotSupported"], r ? 100*p/r : 0}' "$W/results.txt"
done
echo "device lost: $(grep -c ' DeviceLost$' "$W/results.txt") cases (in other: the page refused a WebGPU call and lost the device)"
grep -E ' (Fail|Crash|DeviceLost|InternalError|Timeout|ResourceError)$' "$W/results.txt" > "$W/failures.txt"
echo "failing cases: $(wc -l < "$W/failures.txt") (list: $W/failures.txt); first:"; head -12 "$W/failures.txt" | sed 's/^/  /'
} | tee "$W/summary.txt"
