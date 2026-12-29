#!/bin/bash
# run1.sh BROWSER OUT ROUNDS K [PRE]
S=/tmp/claude-0/s/811604267302/scratchpad/sp; cd $S
if [ "$1" = webkit ]; then BP=$S/../pwwk/b; else BP=/opt/pw-browsers; fi
BROWSER=$1 PLAYWRIGHT_BROWSERS_PATH=$BP PW=/opt/node-tools/node_modules/playwright/index.mjs ROOT=${ROOTDIR:-$S/srv} \
VARIANTS="${VARS:-jit2@jittail=0,jit2@jittail=0&kwemu=seats=12,jit2@jittail=0&kwemu=edges=1,jit2@jittail=0&kwemu=edges=1.seats=12}" \
ROUNDS=$3 K=$4 QUIET=${QUIET:-2000} PRE="$5" \
CMDS="${CMDS:-E=i=0; while [ \$i -lt 1000 ]; do /bin/busybox true; i=\$((i+1)); done;;F=i=0; while [ \$i -lt 1000 ]; do ( : ); i=\$((i+1)); done}" \
node bin/spawn-bench.mjs > out/$2 2>&1
