#!/bin/sh
# r.sh K PHASE OUT [QUERY]: K=W (WPE) or C (Chromium); neutral command line on purpose (other agents' gates)
F=/tmp/claude-0/s/811604267302/scratchpad/fex
[ "$1" = W ] && { export BROWSER=webkit PLAYWRIGHT_BROWSERS_PATH=/tmp/claude-0/s/811604267302/scratchpad/pwwk/b; } || export BROWSER=chromium
export PHASE=$2 QUERY=$4 UDD_BASE=$F/udd FILES=$F/serve CACHE=$F/cache PW=/opt/node-tools/node_modules/playwright WS=$F/nm/node_modules/ws
cd /home/user/InkShell-wa && git show origin/main:ROADMAP.md | grep -q '^CONTROLE: seguir' || { echo stopped; exit 1; }
exec timeout 9000 node $F/la.mjs > $F/$3 2>&1
