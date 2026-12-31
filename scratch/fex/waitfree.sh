#!/bin/sh
# waits until no browser process runs and the 1-min load is below 1.0 (max ~9.5 min); exit 1 if still busy
for i in $(seq 1 57); do
  n=$(pgrep -x 'chrome|chromium|headless_shell|WebKitWebProcess|WPEWebProcess|MiniBrowser|pw_run.sh' | wc -l)
  l=$(cut -d' ' -f1 /proc/loadavg)
  if [ "$n" -eq 0 ] && awk "BEGIN{exit !($l<1.0)}"; then echo "FREE load=$l"; exit 0; fi
  sleep 10
done
echo "BUSY n=$n load=$l"; exit 1
