#!/bin/sh
# Installs Playwright, its browsers and their Ubuntu packages (action.yml calls it).
# apt checks the size of every cached package (not its hash) and downloads the ones that are missing, old or damaged.
set -e
debs=$HOME/playwright-debs
archives=/var/cache/apt/archives
start=$(date +%s)

echo 'APT::Keep-Downloaded-Packages "true";' | sudo tee /etc/apt/apt.conf.d/99keep-packages >/dev/null
if ls "$debs"/*.deb >/dev/null 2>&1; then
  sudo cp "$debs"/*.deb "$archives"/
  echo "packages from the cache: $(ls "$debs" | wc -l)"
else
  echo 'packages from the cache: 0, everything is downloaded'
fi

# PACKAGES and BROWSERS are lists, so they are split on purpose
# shellcheck disable=SC2086
npm i -s --no-save --no-package-lock "playwright@$VERSION" $PACKAGES
# shellcheck disable=SC2086
npx playwright install-deps $BROWSERS
[ "$XVFB" != true ] || sudo apt-get install -y -q xvfb >/dev/null
echo "Ubuntu packages ready after $(($(date +%s) - start)) s"
# shellcheck disable=SC2086
npx playwright install $BROWSERS
echo "Playwright $(npx playwright --version | sed 's/^Version //') ready after $(($(date +%s) - start)) s"
