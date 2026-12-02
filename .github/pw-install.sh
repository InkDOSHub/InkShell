#!/bin/sh
# Reliable Playwright install for CI: usage pw-install.sh <version> <browser>...
# Same pinned version as before; only adds apt retries/timeouts and resumable retry attempts
# (apt keeps partly downloaded .debs, so a retry after a stalled mirror continues instead of restarting).
v=$1; shift
printf 'Acquire::Retries "5";\nAcquire::http::Timeout "20";\nAcquire::https::Timeout "20";\n' | sudo tee /etc/apt/apt.conf.d/99ci-retry >/dev/null
t0=$(date +%s)
for i in 1 2 3; do timeout 120 npm i -s --no-save --no-package-lock "playwright@$v" && break; done
for i in 1 2 3; do
  timeout 200 npx playwright install --with-deps "$@" && { echo "playwright $v $* installed in $(( $(date +%s) - t0 ))s (attempt $i)"; exit 0; }
  echo "playwright install attempt $i failed/timed out, retrying"
done
exit 1
