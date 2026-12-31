#!/bin/bash
# waits until no browser runs and the 1-minute load is < 1.0, then runs "$@"
N='chrome|chromium|headless_shell|WebKitWebProcess|WebKitWebProces|WebKitNetworkProcess|WebKitNetworkPr|MiniBrowser|WPEWebProcess'
while :; do
  busy=0
  for n in chrome chromium headless_shell WebKitWebProces WebKitNetworkPr MiniBrowser WPEWebProcess; do pgrep -x "$n" >/dev/null && busy=1; done
  l=$(cut -d' ' -f1 /proc/loadavg)
  if [ $busy = 0 ] && awk -v l=$l 'BEGIN{exit !(l<1.0)}'; then break; fi
  sleep 20
done
echo "gate passed $(date -u +%H:%M:%S) load $l"
exec "$@"
