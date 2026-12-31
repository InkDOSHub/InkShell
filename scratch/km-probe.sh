#!/bin/bash
# usage: km-probe.sh side browser scenarios [env...]
SP=/tmp/claude-0/s/811604267302/scratchpad
export PW=/opt/node-tools/node_modules/playwright
side=$1; br=$2; sc=$3; shift 3
if [ $side = before ]; then cd /home/user/InkShell-kmbase; else cd /home/user/InkShell-km; fi
if [ $br = webkit ]; then export PLAYWRIGHT_BROWSERS_PATH=$SP/pwwk/b; else export PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers; fi
env "$@" BROWSER=$br timeout 1500 node x86jit/tests/worker-mem.mjs $sc 2>&1 | sed -n '/^\[container/,$p'
