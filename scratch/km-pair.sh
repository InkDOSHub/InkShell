#!/bin/bash
# paired 7z rating: configs alternate; usage km-pair.sh browser rounds
S=/tmp/claude-0/s/811604267302/scratchpad/km-probe.sh
br=$1; n=$2
for r in $(seq $n); do
  for o in "{\"nudgeMs\":0}" "{\"nudgeMs\":20,\"nudgeMb\":32}" "{\"nudgeMs\":50,\"nudgeMb\":32}"; do
    l=$($S after $br jit K=1 PROG=7zzs ARGS='b 1 -mmt1 -md18' MB=0 OPTS="$o" | grep '^| jit')
    echo "$r $o $(echo "$l" | awk -F'|' '{print $4}') $(echo "$l" | grep -o '"rating":[0-9]*,"ms":[0-9]*')"
  done
done
