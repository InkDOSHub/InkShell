#!/bin/sh
# usage: x87count.sh ELF... : static count of x87 instructions (mnemonic column of objdump)
for L in "$@"; do
  objdump -d --no-show-raw-insn "$L" 2>/dev/null | awk -F'\t' 'NF>=2 { split($2,a," "); m=a[1]; if (m ~ /^(rep|lock|notrack|bnd|data16|addr32)$/) m=a[2]; if (m ~ /^f/ && m !~ /^(fxsave|fxrstor|fxsave64|fxrstor64|fwait|femms)$/) print m }' > m.txt
  echo "$(basename $L): $(wc -l < m.txt) x87, $(sort -u m.txt | wc -l) kinds: $(sort m.txt | uniq -c | sort -rn | head -14 | awk '{printf "%s %s, ", $2, $1}')"
done
