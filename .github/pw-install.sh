#!/bin/sh
# Playwright for CI without apt: usage pw-install.sh <version> <browser>...
# The ubuntu mirror used by apt stalls often, so browsers + system libs come from the official image
# mcr.microsoft.com/playwright:v<version>-noble (same pinned version; host is ubuntu-24.04 = noble).
# Browsers -> ~/.cache/ms-playwright, missing libs -> /usr/lib/x86_64-linux-gnu (cp -n, never overwrites; same noble version).
# Fallback if the image route fails: the old `playwright install --with-deps`.
v=$1; shift
t0=$(date +%s); el() { echo $(( $(date +%s) - t0 )); }
for i in 1 2 3; do timeout 120 npm i -s --no-save --no-package-lock "playwright@$v" && break; done
img=mcr.microsoft.com/playwright:v$v-noble; how=image
if timeout 400 docker pull -q "$img" >/dev/null && c=$(docker create "$img") &&
   mkdir -p "$HOME/.cache/ms-playwright" && d=$(mktemp -d) &&
   docker cp "$c:/ms-playwright/." "$HOME/.cache/ms-playwright/" &&
   docker cp "$c:/usr/lib/x86_64-linux-gnu/." "$d/" && sudo cp -an "$d/." /usr/lib/x86_64-linux-gnu/ && sudo ldconfig && rm -rf "$d" &&
   for x in /usr/share /usr/libexec /etc/fonts /etc/alternatives; do d=$(mktemp -d) && docker cp "$c:$x/." "$d/" 2>/dev/null && sudo cp -an "$d/." "$x/"; rm -rf "$d"; done &&
   sudo fc-cache -f >/dev/null 2>&1; true &&
   docker rm "$c" >/dev/null; then
  :
else
  how=apt-fallback
  printf 'Acquire::Retries "5";\nAcquire::http::Timeout "60";\n' | sudo tee /etc/apt/apt.conf.d/99ci-retry >/dev/null
  timeout 300 npx playwright install --with-deps "$@" || exit 1
fi
out="playwright $v $* ready via $how in $(el)s [CI]"
echo "=== SUMMARY ==="; echo "$out"
echo "$out" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
