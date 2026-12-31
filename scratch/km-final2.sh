#!/bin/bash
SP=/tmp/claude-0/s/811604267302/scratchpad
P=$SP/km-probe.sh
echo "== 7z worker paired"
for br in chromium webkit; do for r in 1 2 3 4; do for side in before after; do
  l=$($P $side $br jit K=1 PROG=7zzs ARGS='b 1 -mmt1 -md18' MB=0 | grep '^| jit')
  echo "$br $r $side $(echo "$l" | awk -F'|' '{print $4}') $(echo "$l" | grep -o '"jsc":[a-z]*\|"rating":[0-9]*,"ms":[0-9]*' | tr '\n' ' ')"
done; done; done
echo "== python3 node"
for i in $(seq 10); do for side in kmbase km; do cd /home/user/InkShell-$side
  echo "$i $side $(node x86jit/run-node.mjs /usr/bin/python3 -c 'print(1)' 2>&1 | grep -o '"ms":[0-9.]*')"
done; done
echo "== done"
