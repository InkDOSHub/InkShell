#!/bin/sh
# r2.sh K OUT: phase d in the page; K=W (WebKit) or C (Chromium)
F=/tmp/claude-0/s/811604267302/scratchpad/fex
[ "$1" = W ] && { export BROWSER=webkit PLAYWRIGHT_BROWSERS_PATH=/tmp/claude-0/s/811604267302/scratchpad/pwwk/b; } || export BROWSER=chromium
export PHASE=${PH:-d} QUERY=${Q-&data=0&mem=4096} UDD_BASE=$F/udd FILES=$F/serve CACHE=$F/cache PW=/opt/node-tools/node_modules/playwright WS=$F/nm/node_modules/ws
mkdir -p $F/udd $F/cache
cd /tmp/claude-0/s/811604267302/scratchpad/xwf/wa && git -C /home/user/InkShell show origin/main:ROADMAP.md | grep -q '^CONTROLE: seguir' || { echo stopped; exit 1; }
exec timeout 14000 node $F/la-d.mjs > $F/$2 2>&1
