#!/bin/bash
# usage: tpy.sh DIR LABEL  -> ms for print(1) and workload, 3 runs each
for k in 1 2 3; do
 a=$(node $1/run-node.mjs /usr/local/bin/python3.13 -c 'print(1)' 2>&1 >/dev/null | grep -o '"ms":[0-9.]*,"icount":[0-9]*' )
 b=$(node $1/run-node.mjs /usr/local/bin/python3.13 -c 'import json,re,hashlib;print(sum(range(10**6)))' 2>&1 >/dev/null | grep -o '"ms":[0-9.]*,"icount":[0-9]*,"exit":0,"compiles":[0-9]*,"jitMs":[0-9]*')
 echo "$2 print $a | work $b"
done
