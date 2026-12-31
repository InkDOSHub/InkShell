#!/bin/sh
# ab.sh N OUT: N rounds of phase b, main (wa) and head (wb) alternating order, each gated
F=/tmp/claude-0/s/811604267302/scratchpad/fex; L=/tmp/claude-0/s/811604267302/scratchpad/lse
: > $F/$2
for r in $(seq 1 $1); do
  if [ $((r % 2)) = 1 ]; then o="A B"; else o="B A"; fi
  for t in $o; do
    [ $t = A ] && T=$L/wa || T=$L/wb
    $F/gate.sh > /dev/null || { echo "round $r $t gate timeout" >> $F/$2; }
    TREE=$T PH=b REPS=${REPS:-3} $F/r3.sh W ab-cur.log
    grep -q '^OK   bench' $F/ab-cur.log || echo "round $r $t FAIL" >> $F/$2
    grep -E 'BENCH' $F/ab-cur.log | sed "s/^/$r $t /" >> $F/$2
  done
done
echo DONE >> $F/$2
