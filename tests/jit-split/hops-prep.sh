#!/usr/bin/env bash
# Everything tests/jit-split/hops.sh needs, in DIR: the engine's Node CLI patched to print kwemu's words, and d.ext4 (an Alpine
# aarch64 root with the three programs). The counting engine itself (DIR/stats.wasm) comes from jit-build.yml, modes=["stats"].
#   hops-prep.sh DIR     needs npm, curl, mke2fs; no root, no emulation (apk.static only unpacks the aarch64 packages)
set -euo pipefail
mkdir -p "$1"; cd "$1"
REPO=https://dl-cdn.alpinelinux.org/alpine/v3.24
rm -rf npm root t; mkdir -p npm root/etc/apk t
npm pack -s unkernel@0.3.0-261211-8c60aa6 > /dev/null; tar xzf unkernel-*.tgz -C npm
sed -i 's|^function printKwemuStats(k) {|&\n\tprocess.stderr.write(`[KWWORDS] ${k.icount} ${k.words.join(" ")}\\n`);|' npm/package/dist/cli.mjs
grep -q KWWORDS npm/package/dist/cli.mjs
pkg() { curl -fsSL "$REPO/main/$1/APKINDEX.tar.gz" | tar xzO APKINDEX 2>/dev/null | awk -v p="$2" -F: '$1=="P"{n=$2} $1=="V"&&n==p{print $2}'; }
arch=$(uname -m)
curl -fsSL "$REPO/main/$arch/apk-tools-static-$(pkg "$arch" apk-tools-static).apk" | tar xz -C t sbin/apk.static 2>/dev/null
# --allow-untrusted: only this throw-away test root, over https from Alpine's own server
user=; [ "$(id -u)" = 0 ] || user=--usermode
t/sbin/apk.static add -q --arch aarch64 --root root --initdb --no-scripts $user --allow-untrusted -X "$REPO/main" \
  alpine-baselayout busybox busybox-binsh gzip python3
for a in sh mount poweroff env cksum time; do [ -e root/bin/$a ] || [ -L root/bin/$a ] || ln -s /bin/busybox root/bin/$a; done
mkdir -p root/tmp root/proc root/mnt root/dev
cat > root/tmp/loop.sh <<'L'
i=0; s=0; w=
while [ $i -lt $N ]; do
  i=$((i + 1)); s=$(((s * 31 + i) % 1000003))
  case $s in *7*) w=${w}x;; *) w=${w%x};; esac
done
echo $s ${#w}
L
find root/usr/lib/python3* -name '*.py' | LC_ALL=C sort | xargs cat > t/all.py; head -c 4000000 t/all.py > root/tmp/c4
cat > root/tmp/w5.py <<'P'
import sys, re
t = open('/tmp/c4', encoding='utf-8', errors='replace').read(400000)
def nq(n, r=0, a=0, b=0, d=0):
    if r == n: return 1
    k = 0; f = ~(a | b | d) & ((1 << n) - 1)
    while f:
        p = f & -f; f ^= p; k += nq(n, r + 1, a | p, (b | p) << 1, (d | p) >> 1)
    return k
for _ in range(int(sys.argv[1])):
    c = {}
    for w in re.findall(r'[A-Za-z_]+', t): c[w] = c.get(w, 0) + 1
    x = 0.0
    for i in range(1, 300000): x += 1.0 / (i * i)
    print(len(c), nq(7), x)
P
rm -f d.ext4; mke2fs -q -t ext4 -d root d.ext4 300M
ls -l d.ext4
