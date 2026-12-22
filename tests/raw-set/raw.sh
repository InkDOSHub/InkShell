#!/bin/sh
# Item RAW-SET (owner 22/12, consistency scoreboard): unmodified Alpine programs, the same script in the page's Linux and on
# native arm64 (tests/raw-set.mjs, raw-set.yml). The programs run in a clean Alpine root of their own (/raw, installed by apk from the official repositories),
# with an empty environment: none of InkShell's WebAssembly stubs, aliases or LD_PRELOAD is in reach.
#   raw.sh setup DIR   install the root; DIR has lrhost (lrhost.c)
#   raw.sh run REPS    lines: RAW <program> <rep> <wall s> <user s> <sys s> <cksum of the output>
#   raw.sh vk REPS     vkmark, outside /raw (it needs this system's Vulkan driver): RAWVK <scene> <rep> <frames/s>
R=/raw; REPO=https://dl-cdn.alpinelinux.org/alpine/v3.24
A=/sbin/apk; [ -x $A ] || A=/usr/sbin/apk # Alpine's own apk: InkShell's `apk add python3` gives a WebAssembly build
TIMEF='%e %U %S'
in_raw() { chroot $R /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/tmp LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=0 "$@"; }
SETUP_PK='alpine-baselayout busybox busybox-binsh musl-utils gzip python3 7zip sqlite libretro-gambatte libretro-mgba'

rom() {
  for i in 1 2 3 4; do
    { curl -fsSL -o $R/tmp/$1 https://hh3.gbdev.io/static/$2 || wget -q -O $R/tmp/$1 https://hh3.gbdev.io/static/$2; } 2>/tmp/raw-rom.txt
    echo "$3  $R/tmp/$1" | sha256sum -c > /dev/null 2>&1 && { echo "RAWROM $1 ok"; return; }; sleep 3
  done
  echo "RAWROM $1 FAILED $(tail -c 150 /tmp/raw-rom.txt)"
}

setup() {
  mkdir -p $R/etc/apk $R/dev $R/tmp; $A update -q > /dev/null 2>&1
  for i in 1 2 3 4 5 6; do
    $A add -q --root $R --initdb --no-scripts --keys-dir /etc/apk/keys --repositories-file /dev/null \
      -X $REPO/main -X $REPO/community $SETUP_PK > /tmp/raw-apk.txt 2>&1 && break
    tail -3 /tmp/raw-apk.txt; sleep 5
  done
  chroot $R /bin/busybox --install -s 2>/dev/null
  for a in env seq cat cksum find sort xargs; do [ -e $R/usr/bin/$a ] || [ -e $R/bin/$a ] || chroot $R /bin/busybox ln -s /bin/busybox /usr/bin/$a; done
  for d in null zero urandom; do [ -c $R/dev/$d ] || cp -a /dev/$d $R/dev/; done
  cp "$1/lrhost" $R/tmp/ && chmod 755 $R/tmp/lrhost
  # two homebrew games under the zlib licence (Homebrew Hub): Libbet and the Magic Floor (GB), gbadev-containers (GBA)
  rom gb.rom database-gb/entries/libbet/libbet.gb 079d161bf2bff4f3baec01339b4f6f02ff6f966c69456885a165b97aac11fa12
  rom gba.rom database-gba/entries/breadmakesyoufull_gbadev-containers/files/gbadev-containers_jam.gba d33fcfe3cdf70316550e7b29a4caa16c2104c6fd8fa6ecc31752a702210b7438
  # the input: Python's own library sources, one file (same package = same bytes on both sides)
  in_raw sh -c 'find /usr/lib/python3* -name "*.py" | LC_ALL=C sort | xargs cat | head -c 12000000 > /tmp/corpus; cksum < /tmp/corpus' | sed 's/^/RAWIN corpus /'
  cat > $R/tmp/loop.sh <<'X'
i=0; s=0; w=
while [ $i -lt 600000 ]; do
  i=$((i + 1)); s=$(((s * 31 + i) % 1000003))
  case $s in *7*) w=${w}x;; *) w=${w%x};; esac
done
echo $s ${#w}
X
  cat > $R/tmp/spawn.sh <<'X'
i=0; while [ $i -lt 1000 ]; do i=$((i + 1)); /bin/busybox true; done; echo $i
X
  cat > $R/tmp/w.py <<'X'
import json, re, hashlib
t = open('/tmp/corpus', encoding='utf-8', errors='replace').read(3000000)
c = {}
for w in re.findall(r'[A-Za-z_]+', t): c[w] = c.get(w, 0) + 1
top = sorted(c.items(), key=lambda x: (-x[1], x[0]))[:20000]
j = json.dumps(top); assert json.loads(j)[0][0] == top[0][0]
def nq(n, r=0, a=0, b=0, d=0):
    if r == n: return 1
    k = 0; f = ~(a | b | d) & ((1 << n) - 1)
    while f:
        p = f & -f; f ^= p; k += nq(n, r + 1, a | p, (b | p) << 1, (d | p) >> 1)
    return k
x = 0.0
for i in range(1, 5000000): x += 1.0 / (i * i)
print(len(c), top[:3], nq(9), x, hashlib.sha256(j.encode()).hexdigest())
X
  cat > $R/tmp/w.sql <<'X'
CREATE TABLE t(id INTEGER PRIMARY KEY, k INTEGER, name TEXT, v REAL);
BEGIN; WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000)
INSERT INTO t SELECT i, (i * 7919) % 10007, 'item-' || ((i * 104729) % 200003), i * 0.5 FROM n; COMMIT;
CREATE INDEX tk ON t(k); CREATE INDEX tn ON t(name);
SELECT count(*), sum(v), min(name), max(name) FROM t WHERE k BETWEEN 1000 AND 6000;
SELECT k, count(*), sum(v) FROM t GROUP BY k ORDER BY 3 DESC, 1 LIMIT 5;
SELECT count(*) FROM t a JOIN t b ON b.k = a.k AND b.id < a.id WHERE a.id % 10 = 0;
UPDATE t SET v = v + 1 WHERE name LIKE 'item-1%'; DELETE FROM t WHERE k % 3 = 0; SELECT count(*), sum(v) FROM t; PRAGMA integrity_check;
X
  for b in /bin/busybox /bin/gzip /usr/bin/python3 /usr/bin/7zz /usr/bin/7z /usr/bin/sqlite3 /usr/lib/libsqlite3.so.0 /lib/ld-musl-aarch64.so.1 /usr/lib/libpython3.14.so.1.0 /usr/lib/libretro/gambatte_libretro.so /usr/lib/libretro/mgba_libretro.so; do
    [ -f $R$b ] && echo "RAWSHA $b $(chroot $R /bin/busybox sha256sum $b | cut -c1-16)"
  done
  Z=$(ls $R/usr/bin/7zz $R/usr/bin/7z 2>/dev/null | head -1); echo "${Z#$R}" > $R/tmp/7zname
  echo "RAWSETUP cpus $(nproc) mem $(awk '/MemTotal/ { printf "%d", $2 / 1024 }' /proc/meminfo) MB $(uname -mr)"
}

one() { # one NAME REP command... (the command's output is checked, its time printed)
  n=$1 r=$2; shift 2
  busybox time -o /tmp/raw.t -f "$TIMEF" chroot $R /usr/bin/env -i PATH=/usr/bin:/bin HOME=/tmp LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=0 "$@" > /tmp/raw.o 2>/tmp/raw.e; rc=$?
  [ $rc = 0 ] || { echo "RAWERR $n $r rc $rc $(tail -c 200 /tmp/raw.e | tr '\n' ' ')"; }
  echo "RAW $n $r $(tail -1 /tmp/raw.t) $rc:$(cksum < /tmp/raw.o | cut -d' ' -f1)"
}
run() {
  Z=$(cat $R/tmp/7zname)
  for r in $(seq "$1"); do
    one shloop $r sh /tmp/loop.sh
    one spawn $r sh /tmp/spawn.sh
    one gzip $r gzip -6 -n -c /tmp/corpus
    in_raw gzip -6 -n -c /tmp/corpus > $R/tmp/c.gz; one gunzip $r gzip -dc /tmp/c.gz /tmp/c.gz /tmp/c.gz /tmp/c.gz /tmp/c.gz /tmp/c.gz /tmp/c.gz /tmp/c.gz
    one python $r python3 /tmp/w.py
    rm -f $R/tmp/c.7z; one 7z $r $Z a -bd -bso0 -mmt=1 -mx=3 -mtm=off /tmp/c.7z /tmp/corpus
    one un7z $r sh -c "for i in 1 2 3 4 5 6; do $Z x -so -mmt=1 /tmp/c.7z || exit 1; done"
    rm -f $R/tmp/w.db; one sqlite $r sqlite3 -init /dev/null /tmp/w.db '.read /tmp/w.sql'
    one gb $r /tmp/lrhost /usr/lib/libretro/gambatte_libretro.so /tmp/gb.rom 6000
    [ "$r" = 1 ] && sed 's/^/RAWEMU /' /tmp/raw.o
    one gba $r /tmp/lrhost /usr/lib/libretro/mgba_libretro.so /tmp/gba.rom 1200
    [ "$r" = 1 ] && sed 's/^/RAWEMU /' /tmp/raw.o
  done
}
vk() {
  for i in 1 2 3 4 5; do $A add -q -X $REPO/main -X $REPO/community vkmark vulkan-loader $VKPK > /tmp/raw-vk.txt 2>&1 && break; sleep 5; done
  echo "RAWSHA vkmark $(sha256sum "$(command -v vkmark)" | cut -c1-16)"
  # one run per scene, so a scene that crashes a driver is named and the others still count
  for r in $(seq "$1"); do
    for c in vertex texture shading cube desktop; do
      timeout 120 vkmark --winsys headless -s 640x400 -b $c:duration=4 > /tmp/raw.v 2>&1; rc=$?
      [ "$r$c" = 1vertex ] && grep -i 'device name' /tmp/raw.v | sed 's/^ */RAWVKD /'
      f=$(sed -n 's/.*FPS: *\([0-9]*\).*/\1/p' /tmp/raw.v | head -1); echo "RAWVK $c $r ${f:-0} rc $rc"
      [ $rc = 0 ] || tail -3 /tmp/raw.v | sed 's/^/RAWVKE /' | cut -c1-200
    done
  done
}
"$@"
