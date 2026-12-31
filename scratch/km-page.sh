#!/bin/bash
# usage: km-page.sh side(before|after) browser K [extra env assignments]
SP=/tmp/claude-0/s/811604267302/scratchpad
export PW=/opt/node-tools/node_modules/playwright
side=$1; br=$2; k=$3; shift 3
if [ $side = before ]; then cd /home/user/InkShell-kmbase; else cd /home/user/InkShell-km; fi
if [ $br = webkit ]; then export PLAYWRIGHT_BROWSERS_PATH=$SP/pwwk/b; else export PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers; fi
env "$@" BROWSER=$br K=$k timeout 1500 node x86jit/tests/x86run-mem.mjs > $SP/km-$side-$br.log 2>&1
grep -A3 "=== SUMMARY" $SP/km-$side-$br.log | tail -2
grep "^process\|^before" $SP/km-$side-$br.log
