#!/bin/sh
# Copies the pinned unkernel files the page needs into vendor/unkernel/ (or, with --check, checks that
# the committed copies match them byte for byte). Source: npm package unkernel@VERSION (SDK web entry,
# kernel) + the Alpine image from the GitHub release of the same version (size + sha256 from distros.json).
# Item M17: then applies vendor/unkernel/INKSHELL.patch (InkShell's MIT changes to the SDK host side: zero-copy recv +
# buffer pools in vsock/NIC/9p; re-apply on every update) to the JavaScript files.
# usage: sh tools/vendor-unkernel.sh [--check]     (from the repo root)
set -e
V=0.2.0-261127-3b71fa5
D=vendor/unkernel
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
(cd "$T" && npm pack -q "unkernel@$V" >/dev/null && tar -xzf "unkernel-$V.tgz")
curl -fsSL --retry 3 -o "$T/distros.json" "https://github.com/pithings/unkernel/releases/download/v$V/distros.json"
curl -fsSL --retry 3 -o "$T/alpine.erofs" "https://github.com/pithings/unkernel/releases/download/v$V/alpine.erofs"
want=$(node -e 'const d=require(process.argv[1]).distros.find(x=>x.name==="alpine");console.log(d.sha256)' "$T/distros.json")
echo "$want  $T/alpine.erofs" | sha256sum -c -
P=$T/package
mkdir -p "$T/v/vendor/unkernel" && cp -r "$P/dist/." "$T/v/vendor/unkernel/"
(R=$PWD; cd "$T/v" && git apply -p1 "$R/$D/INKSHELL.patch") && echo "INKSHELL.patch applied"
for f in web.mjs _chunks/core.mjs _chunks/vk-host.mjs _chunks/vk-shader.mjs; do cp "$T/v/vendor/unkernel/$f" "$P/dist/$f"; done
FILES="web.mjs _chunks/core.mjs _chunks/vk-host.mjs _chunks/vk-shader.mjs unkernel.wasm"
if [ "$1" = --check ]; then
  for f in $FILES; do cmp "$P/dist/$f" "$D/$f"; done
  cmp "$T/alpine.erofs" "$D/alpine.erofs"
  for f in LICENSE LICENSE-MIT THIRD-PARTY.md; do cmp "$P/$f" "$D/$f"; done
  echo "vendor/unkernel matches unkernel@$V"
  exit 0
fi
mkdir -p "$D/_chunks"
for f in $FILES; do cp "$P/dist/$f" "$D/$f"; done
cp "$T/alpine.erofs" "$D/alpine.erofs"
cp "$P/LICENSE" "$P/LICENSE-MIT" "$P/THIRD-PARTY.md" "$D/"
echo "$V" > "$D/VERSION"
ls -l "$D" "$D/_chunks"
