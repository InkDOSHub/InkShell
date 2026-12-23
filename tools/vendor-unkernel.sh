#!/bin/sh
# Copies the pinned unkernel files the page needs into vendor/unkernel/ (or, with --check, checks that
# the committed copies match them byte for byte). Source: npm package unkernel@VERSION (SDK web entry,
# kernel) + the Alpine image from the GitHub release of the same version (size + sha256 from distros.json).
# usage: sh tools/vendor-unkernel.sh [--check]     (from the repo root)
set -e
V=0.3.0-261211-8c60aa6
D=vendor/unkernel
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
(cd "$T" && npm pack -q "unkernel@$V" >/dev/null && tar -xzf "unkernel-$V.tgz")
curl -fsSL --retry 3 -o "$T/distros.json" "https://github.com/pithings/unkernel/releases/download/v$V/distros.json"
curl -fsSL --retry 3 -o "$T/alpine.erofs" "https://github.com/pithings/unkernel/releases/download/v$V/alpine.erofs"
want=$(node -e 'const d=require(process.argv[1]).distros.find(x=>x.name==="alpine");console.log(d.sha256)' "$T/distros.json")
echo "$want  $T/alpine.erofs" | sha256sum -c -
P=$T/package
# item WDB-RETRY: web.mjs carries a small patch (OPFS extent open retry); applied to the npm copy so --check and a re-vendor keep it
node tools/patch-unkernel-opfs.mjs "$P/dist/web.mjs"
# item ICD-BIN: the Vulkan renderer takes the guest ICD's binary command records (tools/patch-unkernel-vk.mjs)
node tools/patch-unkernel-vk.mjs "$P/dist/_chunks/core.mjs"
# item APK-SLOW: a list of Wisp relays is an order, not a race (both copies of the SDK's connect)
node tools/patch-unkernel-relay.mjs "$P/dist/web.mjs" "$P/dist/_chunks/core.mjs"
FILES="web.mjs _chunks/core.mjs _chunks/client.mjs _chunks/vk-host.mjs _chunks/vk-shader.mjs unkernel.wasm kwvk-naga.wasm" # kwvk-naga.wasm: item VK-ON, the guest Vulkan shader translator (loaded on the first Vulkan program, ?vk=1)
# item UK-UPDATE: the SDK files import each other with ?v=<version date-hash> (sw.js keeps unversioned files until UPDATE)
# the tag has a suffix for each change of our patches (.b1: ICD-BIN, .b2: CTS-CRASH depth/stencil copies, .b3: CTS-CRASH groups B-F, .b4: APK-SLOW relay order, .b5: VK-LOST-HANG), so pages load the patched chunks, not a kept copy
TAG=${V#*-}.b5
grep -q "?v=$TAG'" uk-graphics.js || { echo "uk-graphics.js: the ?vk=1 prefetch must name ?v=$TAG (offline windows, item WL-OFFLINE)" >&2; exit 1; }
node tools/patch-unkernel-version.mjs "$TAG" $(for f in $FILES; do case $f in *.mjs) echo "$P/dist/$f";; esac; done)
if [ "$1" = --check ]; then
  for f in $FILES; do
    # item S2: unkernel.wasm may be the npm bundle with its kernel rebuilt (CONFIG_SWAP=y; vendor/unkernel/KERNEL says how):
    # then it must match KERNEL's sha256, and KERNEL's npm-sha256 must be this npm bundle
    if [ "$f" = unkernel.wasm ] && [ -f "$D/KERNEL" ]; then
      grep -qx "npm-sha256 $(sha256sum "$P/dist/$f" | cut -d' ' -f1)" "$D/KERNEL"
      grep -qx "sha256 $(sha256sum "$D/$f" | cut -d' ' -f1)" "$D/KERNEL"
      echo "unkernel.wasm = rebuilt kernel (vendor/unkernel/KERNEL), npm bundle base checked"; continue
    fi
    cmp "$P/dist/$f" "$D/$f"
  done
  cmp "$T/alpine.erofs" "$D/alpine.erofs.gz" # .gz name: GitHub Pages gzips other types even for Range requests (BOOT-SAFE)
  for f in LICENSE LICENSE-MIT THIRD-PARTY.md; do cmp "$P/$f" "$D/$f"; done
  echo "vendor/unkernel matches unkernel@$V"
  exit 0
fi
mkdir -p "$D/_chunks"
for f in $FILES; do cp "$P/dist/$f" "$D/$f"; done
rm -f "$D/KERNEL" "$D/kernel-config.diff" "$D/kw_defconfig-swap.patch"
echo "note: unkernel.wasm = the npm kernel (upstream has CONFIG_SWAP/ZRAM/ZSWAP since 261202; item S2's own rebuild, uk-kernel.yml, is not needed)"
cp "$T/alpine.erofs" "$D/alpine.erofs.gz"
cp "$P/LICENSE" "$P/LICENSE-MIT" "$P/THIRD-PARTY.md" "$D/"
echo "$V" > "$D/VERSION"
ls -l "$D" "$D/_chunks"
