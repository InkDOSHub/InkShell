#!/bin/sh
# Reliable Playwright install for CI: usage pw-install.sh <version> <browser>...
# Same pinned versions as before; adds apt retries, resumable retry attempts (apt keeps partly
# downloaded .debs) and, from attempt 2, a switch of the apt mirror. Last output lines go to the step summary on failure.
v=$1; shift
printf 'Acquire::Retries "5";\nAcquire::http::Timeout "60";\nAcquire::https::Timeout "60";\n' | sudo tee /etc/apt/apt.conf.d/99ci-retry >/dev/null
t0=$(date +%s); log=${RUNNER_TEMP:-/tmp}/pw-install.log
for i in 1 2 3; do timeout 120 npm i -s --no-save --no-package-lock "playwright@$v" && break; done
for i in 1 2 3; do
  if [ "$i" = 2 ]; then sudo sed -i 's#azure\.archive\.ubuntu\.com#archive.ubuntu.com#g' /etc/apt/sources.list /etc/apt/sources.list.d/* 2>/dev/null; sudo apt-get update -q >/dev/null 2>&1; fi
  timeout 220 npx playwright install --with-deps "$@" >"$log" 2>&1 && { echo "playwright $v $* installed in $(( $(date +%s) - t0 ))s (attempt $i)"; exit 0; }
  echo "playwright install attempt $i failed (exit $?) after $(( $(date +%s) - t0 ))s; last lines:"; tail -n 8 "$log" | cut -c1-200
  { echo "=== SUMMARY ==="; echo "playwright $v $*: attempt $i FAILED at $(( $(date +%s) - t0 ))s"; tail -n 6 "$log" | cut -c1-200; } >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
done
exit 1
