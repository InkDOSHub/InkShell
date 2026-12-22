# EXEC-SELF: fetch what the guest needs into DIR: Claude Code (from its own download host, never kept in this repository), bun.
# A new bash build is tested by putting it in DIR as bash.wasm; without it the guest uses the catalog's bash.
# usage: sh tests/exec-self/kit.sh DIR [claude version]
set -e
D=$1; V=${2:-2.1.356}; A=https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64
mkdir -p "$D/apk"
get() { curl -fsSL --retry 3 -o "$1" "$2"; }
[ -s "$D/claude" ] || get "$D/claude" "https://downloads.claude.ai/claude-code-releases/$V/linux-arm64-musl/claude"
[ -s "$D/bun" ] || { get "$D/bun.tgz" "$(npm view @oven/bun-linux-aarch64-musl@1.5.0 dist.tarball)"; tar -xzOf "$D/bun.tgz" package/bin/bun > "$D/bun"; }
get "$D/idx.tgz" $A/APKINDEX.tar.gz
tar -xzOf "$D/idx.tgz" APKINDEX > "$D/index"
for p in libgcc libstdc++; do
  v=$(awk -v p="$p" 'BEGIN { RS = ""; FS = "\n" } { n = v = ""; for (i = 1; i <= NF; i++) { if ($i == "P:" p) n = 1; if ($i ~ /^V:/) v = substr($i, 3) } if (n) print v }' "$D/index")
  get "$D/apk/$p.apk" "$A/$p-$v.apk"
done
cp tests/exec-self/mock.js tests/exec-self/cmd.txt "$D/"
new=; [ -s "$D/bash.wasm" ] && new=bash.wasm
tar -C "$D" -cf "$D/kit.tar" apk mock.js cmd.txt $new
ls -l "$D/claude" "$D/bun" "$D/kit.tar"
