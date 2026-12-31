#!/bin/bash
# What: after a push, cancel every unfinished workflow run of that commit except the item's own (AGENTS.md "Production
# first": only the item's workflow). Raising app.js?v= or unkernel.js?v= starts ~30 workflows whose paths match; most
# are not about the item (27/12: 60 runs cancelled by hand for two PRs).
# usage: tools/ci-only.sh SHA 'REGEX of workflow names to keep'   e.g. tools/ci-only.sh HEAD 'TERM-VIDEO|^TIDY$|^Linux test$'
# WAIT=seconds before looking (default 40: GitHub creates the runs a little after the push). REPO=owner/name.
set -u
O="repos/${REPO:-Inkterminal/InkShell}"
sha=$(git rev-parse "$1")
keep=$2
sleep "${WAIT:-40}"
# runs keep appearing for a while after a push: repeat until a pass finds nothing to cancel (at most 5 passes)
for pass in 1 2 3 4 5; do
  n=$(gh api "$O/actions/runs?head_sha=$sha&per_page=100" --jq '.workflow_runs[]|select(.status!="completed")|"\(.id)\t\(.name)"' |
    while IFS=$'\t' read -r id name; do
      echo "$name" | grep -qE "$keep" || { gh api -X POST "$O/actions/runs/$id/cancel" >/dev/null 2>&1 && echo "cancelled: $name" >&2 && echo x; }
    done | wc -l)
  [ "$n" = 0 ] && [ "$pass" -gt 1 ] && break
  sleep 15
done
echo "=== SUMMARY ==="
kept=$(gh api "$O/actions/runs?head_sha=$sha&per_page=100" --jq '[.workflow_runs[]|select(.conclusion!="cancelled")|.name]|join(", ")')
echo "OK   CI-ONLY $sha: kept $kept"
