#!/bin/sh
# M3: a folder for tests/m3-catalog.mjs, mounted in the unkernel guest at /mnt/m3:
#   overlay/ (InkShell's overlay), cat/NAME (catalog files, downloaded once, sha256 checked) and
#   wasm-catalog.local (the same entries with the url = /mnt/m3/cat/NAME: apk add reads them from the mount).
# usage (repo root): sh tests/m3-prep.sh DIR name1 name2 ...
# The guest has no network. Its first grep, sort or gzip installs the four programs of FAST (inksoc-fast-install); one that is
# not here waits 81 s for the network, two or more 161 s (item CI-TIDY). So they are always added.
set -e
FAST='gzip grep sort hashtools'
D=$1; shift
for n in $FAST; do case " $* " in *" $n "*) ;; *) set -- "$@" "$n" ;; esac; done
mkdir -p "$D/cat"
rm -rf "$D/overlay" && cp -a overlay "$D/overlay"
: > "$D/wasm-catalog.local"
for n in "$@"; do
  e=$(awk -F '\t' -v n="$n" '!/^#/ && $1 == n' overlay/etc/inksoc/wasm-catalog)
  [ -n "$e" ] || { echo "no catalog entry: $n" >&2; exit 1; }
  f=$D/cat/$n
  # a freshly published wasm-tools release can still be uploading (404 until the asset exists): poll, bounded to 5 min
  u=$(printf '%s' "$e" | cut -f2)
  if [ ! -s "$f" ]; then
    end=$(( $(date +%s) + 300 ))
    until timeout 120 curl -fsSL --retry 3 -o "$f" "$u"; do
      rm -f "$f"
      [ "$(date +%s)" -lt "$end" ] || { echo "catalog file $n not available after 5 min: $u" >&2; exit 1; }
      echo "waiting for $u" >&2; sleep 10
    done
  fi
  echo "$(printf '%s' "$e" | cut -f3)  $f" | sha256sum -c >&2
  printf '%s\n' "$e" | awk -F '\t' -v OFS='\t' -v u="/mnt/m3/cat/$n" '{ $2 = u; print }' >> "$D/wasm-catalog.local"
done
ls -l "$D/cat" >&2
