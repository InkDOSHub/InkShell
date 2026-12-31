#!/bin/bash
SP=/tmp/claude-0/s/811604267302/scratchpad
export PW=/opt/node-tools/node_modules/playwright
D=$1; BR=$2; OUT=$SP/$3
cd $D
if [ $BR = webkit ]; then export PLAYWRIGHT_BROWSERS_PATH=$SP/pwwk/b; else export PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers; fi
BROWSER=$BR ONLY=x86run MEM4G=0 X86_BB=$SP/dl/busybox timeout 1500 node x86jit/tests/procipc-page.mjs > $OUT 2>&1
echo "$3 exit $?"
