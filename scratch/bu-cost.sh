#!/bin/bash
SP=/tmp/claude-0/s/811604267302/scratchpad
export PW=/opt/node-tools/node_modules/playwright
for rep in 1 2; do for br in chromium webkit; do for side in before after; do
  if [ $side = before ]; then cd $SP/base; else cd /home/user/InkShell-bu; fi
  if [ $br = webkit ]; then export PLAYWRIGHT_BROWSERS_PATH=$SP/pwwk/b; else export PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers; fi
  BROWSER=$br ONLY=x86run MEM4G=0 TESTS=fork timeout 900 node x86jit/tests/procipc-page.mjs > $SP/bu-cost-$side-$br-$rep.log 2>&1
  echo "$side $br $rep: $(grep -E '^\| x86run \| 1000' $SP/bu-cost-$side-$br-$rep.log) $(grep -E '^\| x86run \| 2000' $SP/bu-cost-$side-$br-$rep.log)"
done; done; done
