#!/usr/bin/env bash
# JIT-FUZZ: random A64 programs on kwemu's JIT against its reference interpreter (fuzz.zig, driver.mjs; docs/JIT-FUZZ.md).
#   run.sh build base|jit2          -> $FUZZ_SRC/out/{base,jit2}{,-smp}.wasm. base = the engine as shipped (upstream commit of
#                                   tools/jit2/build.sh), jit2 = with tools/jit2/patches; -smp = the kernel's SMP variant
#   run.sh fuzz base|jit2 SEED SECONDS [driver options]   (exit 1 on a mismatch; FUZZ_PROCS=N: N seeds from SEED at once)
#   run.sh mutants [SECONDS] [GLOB] each planted bug of mutants/ (on base, or its "# engine:") must be caught, in the form it is in
# Needs zig 0.16.0, node >= 24, git. FUZZ_SRC=dir: where the upstream tree goes (default $TMPDIR/jit-fuzz).
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; top="$(cd "$here/../.." && pwd)"
W="${FUZZ_SRC:-${TMPDIR:-/tmp}/jit-fuzz}"; U="$W/uk"; O="$W/out"
commit="$(sed -n 's/^UK_COMMIT=\([0-9a-f]*\).*/\1/p' "$top/tools/jit2/build.sh")"
[ -n "$commit" ] || { echo "no UK_COMMIT in tools/jit2/build.sh"; exit 1; }
mkdir -p "$U" "$O"

fresh() { # base|jit2: that tree plus the fuzzer
  [ -d "$U/.git" ] || { git init -q "$U"; git -C "$U" remote add origin https://github.com/pithings/unkernel; }
  cd "$U" || return 1
  git cat-file -e "$commit^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$commit" || return 1
  git checkout -q -f --detach "$commit" && git clean -qfd -e zig-out -e .zig-cache || return 1
  cp test/kwemu-jit-host.mjs "$O/" || return 1
  local p
  if [ "$1" = jit2 ]; then for p in "$top"/tools/jit2/patches/*.patch; do git apply --whitespace=nowarn "$p" || return 1; done; fi
  cp "$here/fuzz.zig" src/a64/jit/fuzz.zig && cp "$here/root.zig" src/fuzz_a64.zig && git apply "$here/build.patch"
}
wasm() { # NAME [zig options]
  local n="$1"; shift
  rm -f zig-out/bin/a64-fuzz.wasm
  zig build fuzz ${ZIG_JOBS:+-j$ZIG_JOBS} "$@" && cp zig-out/bin/a64-fuzz.wasm "$O/$n.wasm"
}
drive() { node "$here/driver.mjs" --host "$O/kwemu-jit-host.mjs" --forms "$here/forms.txt" "$@"; }

case "${1:-}" in
build)
  fresh "$2" || { echo "the tree does not apply"; exit 1; }
  wasm "$2" && wasm "$2-smp" -Dkwemu-atomics=true && ls -l "$O"/*.wasm ;;
fuzz)
  b="$2" seed="$3" secs="$4" n="${FUZZ_PROCS:-1}"; shift 4
  f=() p=()
  for ((i = 0; i < n; i++)); do
    drive "$O/$b.wasm,$O/$b-smp.wasm" --name "$b" --seed $((seed + i)) --seconds "$secs" --json "$O/$b-$((seed + i)).json" "$@" & p+=($!) f+=("$O/$b-$((seed + i)).json")
  done
  rc=0; for q in "${p[@]}"; do wait "$q" || rc=1; done
  if [ "$n" -gt 1 ]; then node "$here/merge.mjs" "${f[@]}" || rc=1; fi
  exit $rc ;;
mutants)
  secs="${2:-60}" ok=0 fail=0 sum=
  for m in "$here"/mutants/${3:-*}.patch; do
    n="$(basename "$m" .patch)" want="$(sed -n 's/^# expect: //p' "$m")" r=FAIL t=
    e="$(sed -n 's/^# engine: //p' "$m")"
    if fresh "${e:-base}" && git apply "$m" && wasm "mutant-$n"; then
      out="$(drive "$O/mutant-$n.wasm" --name "$n" --seconds "$secs" --until "$want")"
      s="$(sed -n '/=== SUMMARY ===/,$p' <<<"$out")"
      hit="$(sed -n 's/^  \([0-9]* x .*\)/\1/p' <<<"$s" | grep -E -- "$want" | head -1)"
      t="$(sed -n 's/^[A-Z]* .*: \([0-9]* programs\).* in \([0-9]* s\).*/after \1, \2/p' <<<"$s" | head -1)"
      if [ -n "$hit" ]; then r=OK; t="caught $t: $hit"; else t="NOT caught $t"; fi
      sed -n '/^MISMATCH/,/^END/p' <<<"$out" | tail -12 | cut -c1-400 | sed 's/^/    /'
    else t="does not build, refresh it"; fi
    [ $r = OK ] && ok=$((ok + 1)) || fail=$((fail + 1))
    echo "$r mutant $n: $t"; sum+="$r mutant $n: $t"$'\n'
  done
  echo "=== SUMMARY ==="; printf '%s' "$sum"; echo "OK $ok FAIL $fail"
  [ $fail = 0 ] ;;
*) sed -n '2,8p' "$0"; exit 2 ;;
esac
