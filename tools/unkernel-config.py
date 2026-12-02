# Items S2/S3a: edits pithings/unkernel's kernel/patches/linux/wasm-add-kw_defconfig.patch (the patch that creates
# arch/wasm/configs/kw_defconfig) so the fragment has our options, fixing the hunk's line count. Idempotent.
#   S2:  "# CONFIG_SWAP is not set" -> CONFIG_SWAP=y
#   S3a: + CONFIG_ZRAM=y, CONFIG_ZRAM_BACKEND_LZ4=y, CONFIG_ZRAM_DEF_COMP_LZ4=y (zram selects ZSMALLOC; LZ4 from lib/)
# usage: python3 tools/unkernel-config.py <path of wasm-add-kw_defconfig.patch>
import re, sys
p = sys.argv[1]
lines = open(p).read().split('\n')
ADD = ['CONFIG_ZRAM=y', 'CONFIG_ZRAM_BACKEND_LZ4=y', 'CONFIG_ZRAM_DEF_COMP_LZ4=y']
if '+CONFIG_SWAP=y' not in lines:
    i = lines.index('+# CONFIG_SWAP is not set')
    lines[i] = '+CONFIG_SWAP=y'
i = lines.index('+CONFIG_SWAP=y')
new = ['+' + a for a in ADD if '+' + a not in lines]
lines[i + 1:i + 1] = new
# the hunk that holds the line: "@@ -0,0 +1,N @@" -> N + len(new)
h = max(k for k in range(i) if lines[k].startswith('@@ '))
m = re.match(r'^@@ -0,0 \+1,(\d+) @@(.*)$', lines[h])
assert m, lines[h]
lines[h] = '@@ -0,0 +1,%d @@%s' % (int(m.group(1)) + len(new), m.group(2))
open(p, 'w').write('\n'.join(lines))
print('kw_defconfig: CONFIG_SWAP=y' + ''.join(', ' + a for a in ADD), '(%d line(s) added)' % len(new))
