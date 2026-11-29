#!/bin/sh
# Downloads catalog WASM programs (sha256 checked) and installs them the way `apk add` does, into out/NAME.tar
# (usr/local/bin/<program> + symlinks), for tests/bench-engine.mjs (a NAME ending in .tar is unpacked at / in the VM).
# usage (repo root): sh tests/bench/b-compare/inkshell-tools.sh OUT.tar name1 name2 ...
set -e
OUT=$1; shift
ROOT=$(mktemp -d); mkdir -p out/tools "$ROOT/usr/local/bin"
for n in "$@"; do
  e=$(awk -F '\t' -v n="$n" '$1 == n' overlay/etc/inksoc/wasm-catalog)
  [ -n "$e" ] || { echo "no catalog entry: $n" >&2; exit 1; }
  f=out/tools/$n
  [ -s "$f" ] || timeout 600 curl -fsSL --retry 3 -o "$f" "$(printf '%s' "$e" | cut -f2)"
  echo "$(printf '%s' "$e" | cut -f3)  $f" | sha256sum -c >&2
  first=
  for l in $(printf '%s' "$e" | cut -f6 | tr ',' ' '); do
    if [ -z "$first" ]; then first=$l; mkdir -p "$ROOT$(dirname "$l")"; install -m 755 "$f" "$ROOT$l"
    else ln -sf "$(basename "$first")" "$ROOT$l"; fi
  done
done
tar --format=ustar -C "$ROOT" -cf "$OUT" usr
echo "installed: $(ls "$ROOT/usr/local/bin" | tr '\n' ' ')" >&2
