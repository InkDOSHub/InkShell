#!/bin/bash
# upd.sh PR BRANCH : merge origin/main into the PR branch (no conflicts expected), push, start its gates
set -e
P=$1; B=$2; W=/tmp/claude-0/s/811604267302/scratchpad/upd-$P
cd /home/user/InkShell; git fetch -q origin main $B
git worktree remove --force $W 2>/dev/null || true
git worktree add -q --detach $W origin/$B
cd $W; git merge -q --no-edit -m "Merge main into $B (update before merge)" origin/main
node tools/check-versions.mjs | grep RESULT
git push -q origin HEAD:$B
H=$(git rev-parse HEAD); echo "head $H"
sleep 40; /home/user/InkShell-wr/tools/ci-only.sh $H '^TIDY$|^Linux test$' | tail -1
