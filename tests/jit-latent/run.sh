#!/usr/bin/env bash
# JIT-LATENT: tests/jit-latent/latent_tests.zig on kwemu (upstream commit + tools/jit2/patches), wasm64 with the eager
# JIT host in its variants, and natively. Then each patch of mutants/: a mutant brings one latent item to life, and its
# test must FAIL (or the test proves nothing); a fixed variant must pass. A mutant that no longer applies (a new jit2
# patch moved the code) is a SKIP, shown in the summary: refresh it.
#   tests/jit-latent/run.sh           needs zig 0.16.0, node >= 24, git
#   LATENT_SRC=dir                    where the upstream tree goes (default $TMPDIR/jit-latent)
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; top="$(cd "$here/../.." && pwd)"
W="${LATENT_SRC:-${TMPDIR:-/tmp}/jit-latent}"
commit="$(sed -n 's/^UK_COMMIT=\([0-9a-f]*\).*/\1/p' "$top/tools/jit2/build.sh")"
[ -n "$commit" ] || { echo "no UK_COMMIT in tools/jit2/build.sh"; exit 1; }
mkdir -p "$W"; [ -d "$W/.git" ] || { git init -q "$W"; git -C "$W" remote add origin https://github.com/pithings/unkernel; }
cd "$W" || exit 1
git cat-file -e "$commit^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$commit" || exit 1

fresh() { # the jit2 tree plus the latent tests as their own build step
  git checkout -q -f --detach "$commit" && git clean -qfd -e zig-out -e .zig-cache || return 1
  local p
  for p in "$top"/tools/jit2/patches/*.patch; do git apply --whitespace=nowarn "$p" || return 1; done
  cp "$here/latent_tests.zig" src/a64/jit/latent_tests.zig
  git apply "$here/build.patch"
}
ok=0; fail=0; skip=0
line() { case $1 in OK) ok=$((ok + 1));; SKIP) skip=$((skip + 1));; *) fail=$((fail + 1));; esac; echo "$1 $2"; sum+="$1 $2"$'\n'; }
sum=
log="$W/latent.log"

fresh || { echo "the tree does not apply"; exit 1; }
if zig build latent -Dlatent-only -Dcpu=baseline >"$log" 2>&1; then line OK "latent tests, engine as built (native, simd, no simd, no fma, v2, chain)"
else line FAIL "latent tests, engine as built"; fi
grep -hE 'latent (drop|lanes|reach): |unit \(wasm64' "$log" | sort -u

for m in "$here"/mutants/*.patch; do
  n="$(basename "$m" .patch)"
  want="$(sed -n 's/^# expect: //p' "$m")"; says="$(sed -n 's/^# says: //p' "$m")"
  fresh || { line FAIL "$n: the tree does not apply"; continue; }
  git apply "$m" 2>/dev/null || { line SKIP "$n does not apply, refresh it"; continue; }
  if zig build latent -Dlatent-only -Dcpu=baseline >"$log" 2>&1; then got=pass; else got=fail; fi
  # a mutant must fail in its own test (or stop at its own compile error), not anywhere
  r=FAIL
  if [ "$want" = pass ]; then [ $got = pass ] && grep -qF -- "$says" "$log" && r=OK
  elif [ $got = fail ] && grep -E '^FAIL|error: ' "$log" | grep -qF -- "$want"; then r=OK; fi
  line $r "$n: $got, expected: $want"
  grep -hE '^FAIL|^latent (plan|drop: .*returns|lanes: event|reach)|error: .*plan' "$log" | sort -u | head -4 | sed 's/^/    /'
done
echo "=== SUMMARY ==="
printf '%s' "$sum"
echo "OK $ok FAIL $fail SKIP $skip"
[ $fail = 0 ]
