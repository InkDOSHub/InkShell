#!/bin/sh
# waits (poll 60 s, up to 30 min) until no browser process runs and the 1-min load is below 1.0
for i in $(seq 1 31); do
  n=$(( $(pgrep -x 'chrome|chromium|headless_shell|MiniBrowser|pw_run.sh' | wc -l) + $(pgrep -f 'WebKitWebProcess|WPEWebProcess' | wc -l) ))
  l=$(cut -d' ' -f1 /proc/loadavg)
  if [ "$n" -eq 0 ] && awk "BEGIN{exit !($l<1.0)}"; then echo "FREE load=$l"; exit 0; fi
  echo "busy n=$n load=$l"; sleep 60
done; exit 1
