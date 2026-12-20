#!/bin/sh
# Build the Khronos Vulkan CTS runner (deqp-vk) for the guest: Alpine 3.24 aarch64 (musl), headless (DEQP_USE_HEADLESS: the Linux platform with Vulkan, no X11/Wayland WSI).
# Runs inside an alpine:3.24 container on an arm64 runner. Output: /out/deqp-vk.tar.gz (deqp-vk + its data + mustpass lists).
# usage: docker run --rm -v "$PWD/cts-out:/out" -v "$PWD/tests/exe-web:/s:ro" alpine:3.24 sh /s/build-deqp-vk.sh vulkan-cts-1.4.7.2
set -eu
TAG=${1:-vulkan-cts-1.4.7.2}
apk add -q build-base cmake samurai python3 git linux-headers zlib-dev libpng-dev ccache
export CCACHE_DIR=/out/ccache
cd /tmp
git clone -q --depth 1 -b "$TAG" https://github.com/KhronosGroup/VK-GL-CTS cts
cd cts
python3 external/fetch_sources.py --insecure >/dev/null 2>&1 || python3 external/fetch_sources.py
mkdir b && cd b
cmake .. -G Ninja -DCMAKE_BUILD_TYPE=Release -DDEQP_TARGET=default -DDEQP_USE_HEADLESS=ON \
  -DCMAKE_C_COMPILER_LAUNCHER=ccache -DCMAKE_CXX_COMPILER_LAUNCHER=ccache \
  -DCMAKE_CXX_FLAGS='-D_LARGEFILE64_SOURCE -Wno-error' -DCMAKE_C_FLAGS='-D_LARGEFILE64_SOURCE -Wno-error' >/dev/null
t0=$(date +%s)
samu -j"$(nproc)" deqp-vk 2>&1 | grep -vE '^\[[0-9]+/[0-9]+\]' | tail -60
echo "build s: $(( $(date +%s) - t0 ))"
V=external/vulkancts/modules/vulkan
strip "$V/deqp-vk"
mkdir -p /tmp/pkg/deqp && cp "$V/deqp-vk" /tmp/pkg/deqp/
[ -d "$V/vulkan" ] && cp -r "$V/vulkan" /tmp/pkg/deqp/ || true
mkdir -p /tmp/pkg/deqp/mustpass && cp -r ../external/vulkancts/mustpass/main/* /tmp/pkg/deqp/mustpass/ 2>/dev/null || true
ls -la /tmp/pkg/deqp; du -sh /tmp/pkg/deqp
tar -C /tmp/pkg -czf /out/deqp-vk.tar.gz deqp
ls -la /out/deqp-vk.tar.gz
