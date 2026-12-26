#!/usr/bin/env bash
# Everything tests/jit-split/hops.sh needs, in DIR: the engine's Node CLI patched to print kwemu's words, and d.ext4 (an Alpine
# aarch64 root with the three programs). The counting engine itself (DIR/stats.wasm) comes from jit-build.yml, modes=["stats"].
#   hops-prep.sh DIR     needs npm, curl, mke2fs, clang + lld (lrhost for aarch64 musl); no root, no emulation (apk.static
#                        only unpacks the aarch64 packages). JIT2-WHERE added the Game Boy Advance program of RAW-SET (mGBA core,
#                        tests/raw-set/lrhost.c, the same homebrew ROM).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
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
  -X "$REPO/community" alpine-baselayout busybox busybox-binsh gzip python3 libretro-mgba musl-dev
for a in sh mount poweroff env cksum time; do [ -e root/bin/$a ] || [ -L root/bin/$a ] || ln -s /bin/busybox root/bin/$a; done
mkdir -p root/tmp root/proc root/mnt root/dev
clang --target=aarch64-linux-musl -nostdinc -isystem root/usr/include -O2 -Wall -c -o t/lrhost.o "$here/raw-set/lrhost.c"
ld.lld -s -o root/tmp/lrhost --dynamic-linker /lib/ld-musl-aarch64.so.1 root/usr/lib/crt1.o root/usr/lib/crti.o t/lrhost.o \
  -Lroot/usr/lib -lc root/usr/lib/crtn.o
curl -fsSL -o root/tmp/gba.rom https://hh3.gbdev.io/static/database-gba/entries/breadmakesyoufull_gbadev-containers/files/gbadev-containers_jam.gba
echo "d33fcfe3cdf70316550e7b29a4caa16c2104c6fd8fa6ecc31752a702210b7438  root/tmp/gba.rom" | sha256sum -c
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
# JIT2-RET: realbench's Python step (overlay/usr/local/bin/realbench, pyreport) on a 30,000-line log (realbench: 100,000)
python3 - root/tmp <<'P'
import random, sys
random.seed(7); m = 'GET GET GET GET POST'.split(); c = '200 200 200 200 200 200 304 301 404 500'.split()
p = '/ /index.html /api/v1/items /api/v1/users /static/app.js /static/style.css /login /search /img/logo.png /docs'.split()
with open(sys.argv[1] + '/access.log', 'w') as f:
    for i in range(30000):
        f.write('10.%d.%d.%d - - [10/Dec/2026:%02d:%02d:%02d +0000] "%s %s HTTP/1.1" %s %d\n' % (random.randrange(4), random.randrange(16),
            random.randrange(32), i // 4200 % 24, i // 70 % 60, i % 60, random.choice(m), random.choice(p), random.choice(c), random.randrange(50000)))
P
awk '/^printf .%s/ { on = 1 } on { sub(/> report\.py/, "> root/tmp/report.py"); print } on && /root\/tmp\/report\.py/ { exit }' \
  "$here/../overlay/usr/local/bin/realbench" > t/rp.sh
sh t/rp.sh; python3 -c "import ast; ast.parse(open('root/tmp/report.py').read())"; ls -l root/tmp/report.py root/tmp/access.log
python3 "$here/jit-split/shape.py" && clang --target=aarch64-linux-musl -O2 -ffreestanding -fno-builtin -nostdlib -static \
  -fuse-ld=lld shape.c shape.S -o root/tmp/shape && rm -f shape.c shape.S
rm -f d.ext4; mke2fs -q -t ext4 -d root d.ext4 300M
ls -l d.ext4
