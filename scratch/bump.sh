#!/bin/bash
# usage: bump.sh BASE ; loops until OK
for i in $(seq 1 20); do
  out=$(BASE=$1 node tools/check-versions.mjs 2>&1)
  fails=$(echo "$out" | grep "^FAIL .* but its ?v= did not" | sed -E 's/^FAIL ([^ ]+) changed.*\(([0-9]+)\)$/\1 \2/')
  [ -z "$fails" ] && { echo "$out" | tail -2; break; }
  echo "$fails" | while read f v; do
    b=$(basename $f); n=$((v+1))
    grep -rlF --include='*.js' --include='*.mjs' --include='*.html' "$b?v=$v" . --exclude-dir=node_modules --exclude-dir=vendor --exclude-dir=.git | xargs sed -i "s/\b${b//./\\.}?v=$v\b/$b?v=$n/g"
    echo "bumped $f $v->$n"
  done
done
