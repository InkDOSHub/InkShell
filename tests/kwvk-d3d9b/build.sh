#!/bin/sh
# KWVK-D3D9-B (and KWVK-7A's loc.vert/loc.frag): builds draw.c (with its shaders as SPIR-V arrays) for Alpine aarch64 through tests/vk-callcost/build.sh.
# usage: sh tests/kwvk-d3d9b/build.sh OUT   needs glslangValidator (apt: glslang-tools) + what tests/vk-callcost/build.sh needs
set -e
here="$(cd "$(dirname "$0")" && pwd)"
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
echo "#include <stdint.h>" > "$w/all.c"
for s in tri.vert cull.vert red.frag sw.comp loc.vert loc.frag; do
  glslangValidator -V --target-env vulkan1.1 --vn "spv_$(echo $s | tr . _)" -o "$w/$s.h" "$here/$s" >/dev/null
  cat "$w/$s.h" >> "$w/all.c"
done
cat "$here/draw.c" >> "$w/all.c"
sh "$here/../vk-callcost/build.sh" "$1" "$w/all.c"
