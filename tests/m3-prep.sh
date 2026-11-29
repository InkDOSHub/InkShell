#!/bin/sh
# M3: a folder for tests/m3-catalog.mjs, mounted in the unkernel guest at /mnt/m3:
#   overlay/ (InkShell's overlay), cat/NAME (catalog files, downloaded once, sha256 checked) and
#   wasm-catalog.local (the same entries with the url = /mnt/m3/cat/NAME: apk add reads them from the mount).
# usage (repo root): sh tests/m3-prep.sh DIR name1 name2 ...
set -e
D=$1; shift
mkdir -p "$D/cat"
rm -rf "$D/overlay" && cp -a overlay "$D/overlay"
: > "$D/wasm-catalog.local"
for n in "$@"; do
  e=$(awk -F '\t' -v n="$n" '!/^#/ && $1 == n' overlay/etc/inksoc/wasm-catalog)
  [ -n "$e" ] || { echo "no catalog entry: $n" >&2; exit 1; }
  f=$D/cat/$n
  [ -s "$f" ] || timeout 300 curl -fsSL --retry 3 -o "$f" "$(printf '%s' "$e" | cut -f2)"
  echo "$(printf '%s' "$e" | cut -f3)  $f" | sha256sum -c >&2
  printf '%s\n' "$e" | awk -F '\t' -v OFS='\t' -v u="/mnt/m3/cat/$n" '{ $2 = u; print }' >> "$D/wasm-catalog.local"
done
ls -l "$D/cat" >&2
