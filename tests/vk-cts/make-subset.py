#!/usr/bin/env python3
"""Fixed, documented VK-CTS subset for kwvk (item VK-CTS, EXE-WEB proof 4).
From the Khronos mustpass of TAG (vk-default): dEQP-VK.api.*, dEQP-VK.memory.*, dEQP-VK.pipeline.monolithic.*.
Deterministic sample: cases grouped by their first GROUP_DEPTH name parts, in mustpass order; from each group take
every k-th case so that at most CAP cases remain (k = ceil(n / CAP)). Same TAG + same caps = same list.
usage: python3 make-subset.py vulkan-cts-1.4.7.2 > subset.txt"""
import math, sys, urllib.request
TAG = sys.argv[1] if len(sys.argv) > 1 else 'vulkan-cts-1.4.7.2'
BASE = f'https://raw.githubusercontent.com/KhronosGroup/VK-GL-CTS/{TAG}/external/vulkancts/mustpass/main/'
# (mustpass file filter, group depth, cap per group)
PLAN = [('vk-default/api.txt', 4, 20), ('vk-default/memory.txt', 4, 25), ('vk-default/pipeline/monolithic/', 5, 6)]
get = lambda p: urllib.request.urlopen(BASE + p, timeout=60).read().decode().split()
files = get('vk-default.txt')
out = []
for want, depth, cap in PLAN:
    cases = [c for f in files if f == want or (want.endswith('/') and f.startswith(want)) for c in get(f)]
    groups = {}
    for c in cases: groups.setdefault('.'.join(c.split('.')[:depth]), []).append(c)
    pick = [c for g in groups.values() for c in g[::math.ceil(len(g) / cap)]]
    print(f'# {want}: {len(cases)} cases, {len(groups)} groups (depth {depth}, cap {cap}) -> {len(pick)}', file=sys.stderr)
    out += pick
print('\n'.join(out))
print(f'# total {len(out)}', file=sys.stderr)
