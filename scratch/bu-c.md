CI at head f560c72 (all green): X86-M3 run 52231122236 (chromium + webkit, every step incl. the new socket step, m3, 7zzs, x86setup, remote-node/run-insn), X86-MATRIX 52231155811, Linux test 52231156065, TIDY 52231155998.

| X86-BRIDGE-UNIX step | [CI-Chromium 159] | [CI-WebKit 27.2] |
|---|---|---|
| x86run rows | 11/24 (native 24/24) | 11/24 (native 24/24) |
| gate (8 socket rows) | 8/8 OK | 8/8 OK |
| busybox syslogd + logger, 4 combinations vs the guest's busybox | OK | OK |
| round trip µs, pipe / socketpair (lower = better) | 197 / 190 | 243 / 258 |
| forwarded call fcntl µs | 99 | 137 |
