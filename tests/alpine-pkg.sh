#!/bin/sh
# Alpine's own packages for a guest with no network: DIR/native/NAME.apk, the version of today's package list.
# The guest's apk checks Alpine's signature when it installs the file. usage: sh tests/alpine-pkg.sh DIR name1 name2 ...
set -e
D=$1; shift
U=https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64
mkdir -p "$D/native"
curl -fsSL --retry 3 --max-time 60 "$U/APKINDEX.tar.gz" | tar xzO APKINDEX > "$D/native/index"
for n in "$@"; do
  v=$(awk -v n="$n" '$0 == "P:" n { hit = 1 } /^V:/ && hit { print substr($0, 3); exit } /^$/ { hit = 0 }' "$D/native/index")
  [ -n "$v" ] || { echo "not in Alpine's package list: $n" >&2; exit 1; }
  curl -fsSL --retry 3 --max-time 120 -o "$D/native/$n.apk" "$U/$n-$v.apk"
  echo "$n $v: $(wc -c < "$D/native/$n.apk") bytes" >&2
done
