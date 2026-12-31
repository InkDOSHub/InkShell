#!/bin/bash
# $1 = browser, $2 = log name, rest = env assignments
cd /tmp/claude-0/s/811604267302/scratchpad/wt1
B=$1; L=$2; shift 2
export PW=/opt/node-tools/node_modules/playwright/index.mjs BROWSER=$B
if [ $B = webkit ]; then export PLAYWRIGHT_BROWSERS_PATH=/tmp/claude-0/s/811604267302/scratchpad/pwwk/b; else export PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers; fi
env "$@" /tmp/claude-0/s/811604267302/scratchpad/gate-run.sh node tests/cores-default.mjs > /tmp/claude-0/s/811604267302/scratchpad/$L 2>&1
