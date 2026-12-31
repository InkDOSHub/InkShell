#!/bin/bash
S=/tmp/claude-0/s/811604267302/scratchpad
for w in m78 1077pr; do cd $S/mt/$w
  cp x86jit/tests/gen-insn.mjs $S/g-$w.bak; git show origin/main:x86jit/tests/gen-insn.mjs > x86jit/tests/gen-insn.mjs
  nice taskset -c 2 timeout 900 node ../../hlist2.mjs $S/k1-$w.txt x86jit/tests/run-insn.mjs 2>&1 | tail -1 | cut -c1-40
  cp $S/g-$w.bak x86jit/tests/gen-insn.mjs
  nice taskset -c 2 timeout 600 node ../../hlist2.mjs $S/k2-$w.txt x86jit/run-node.mjs $S/bb/busybox find /usr -type f 2>/dev/null | md5sum
  nice taskset -c 2 timeout 300 node ../../hlist2.mjs $S/k3-$w.txt x86jit/run-node.mjs x86jit/tests/bin/sum_mem.10000000 >/dev/null 2>&1
  X86_MEM=wine nice taskset -c 2 timeout 600 node ../../hlist2.mjs $S/k4-$w.txt x86jit/run-node.mjs $S/bb/busybox find /usr -type f 2>/dev/null | md5sum
  X86_MEM=wine nice taskset -c 2 timeout 300 node ../../hlist2.mjs $S/k5-$w.txt x86jit/run-node.mjs x86jit/tests/bin/sum_mem.10000000 >/dev/null 2>&1
done
for k in 1 2 3 4 5; do echo "k$k $(wc -l < $S/k$k-m78.txt) $(cmp -s $S/k$k-m78.txt $S/k$k-1077pr.txt && echo IDENT || echo DIFF)"; done
cd $S/mt/1077pr/x86jit; R=""
for t in run-insn remote-node runaway region-cap devfiles readlink mmap raise mem2 shm sweep-fds sse42-real rep-bulk; do o=$(nice taskset -c 2 timeout 900 node tests/$t.mjs 2>&1 | tail -1); echo "$o" | grep -qE "^(OK|RESULT OK)" && R="$R $t:ok" || R="$R $t:FAIL[$o]"; done; echo "tests:$R"
