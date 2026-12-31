#!/bin/bash
# chain-step.sh MAINSHA PR BRANCH PREVHEAD : validate main at MAINSHA, then bring PR's BRANCH onto main.
# Stops (exit 1) on any red gate on main, a non-ancestor previous head, or a tree change from the merge.
set -u
O=repos/Inkterminal/InkShell
M=$1 PR=$2 BR=$3 PREV=$4
S=/tmp/claude-0/s/811604267302/scratchpad
cd /home/user/InkShell || exit 1
gh api -X POST $O/actions/workflows/x86-m3.yml/dispatches -f ref=main >/dev/null
gh api -X POST $O/actions/workflows/x86-matrix.yml/dispatches -f ref=main >/dev/null
sleep 30
while :; do
  s=$(gh api "$O/actions/runs?head_sha=$M&per_page=100" --jq '[.workflow_runs[]|select(.name|test("X86-M3|MATRIX|^Linux test"))|"\(.name[:10])=\(.status)/\(.conclusion)"]|join(" ")')
  echo "$(date -u +%T) main: $s"
  echo "$s" | grep -qE "queued|in_progress" || break
  sleep 60
done
if echo "$s" | grep -qvE "^$" && echo "$s" | tr " " "\n" | grep -v "success" | grep -q "="; then echo "STOP: red gate on main $M"; exit 1; fi
git fetch -q origin main "$BR"
W=$S/m$PR
git worktree remove --force $W 2>/dev/null
git worktree add -q --detach $W origin/$BR || exit 1
cd $W
git merge-base --is-ancestor "$PREV" HEAD || { echo "STOP: $PREV is not an ancestor of $BR"; exit 1; }
git merge --no-edit -q origin/main >/dev/null 2>&1 || { git checkout -q --ours -- . && git add -A; }
git diff --quiet origin/$BR -- . || { echo "STOP: merging main changes the tree of $BR"; git diff --stat origin/$BR | tail -3; exit 1; }
git -c user.name="$(git log -1 --format=%an origin/$BR)" -c user.email="$(git log -1 --format=%ae origin/$BR)" \
  commit -qm "Merge main (previous squash) into $BR; tree unchanged

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE" 2>/dev/null
git push -q origin HEAD:$BR || exit 1
H=$(git rev-parse HEAD)
gh api -X PATCH $O/pulls/$PR -f base=main --jq '"PR \(.number) base=\(.base.ref) head=\(.head.sha[:8])"'
sleep 40
/home/user/InkShell-wr/tools/ci-only.sh $H 'X86-M3|^TIDY$|^Linux test$|X86-MATRIX' >/dev/null 2>&1
gh api -X POST $O/actions/workflows/x86-m3.yml/dispatches -f ref=$BR >/dev/null
cd /home/user/InkShell
node $S/merge-gate.mjs $PR --wait 2>&1 | tail -8
