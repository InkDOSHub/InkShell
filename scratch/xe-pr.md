Do not merge without the owner's explicit approval for this PR.

## X86RUN-EXEC: a signal sent to `x86run` reaches the x86 program

Stacked on #1063 (signals through the x86 bridge), which is stacked on #1059.

**Bug** (found by #1063, older than it): `timeout 1 x86run sleep 5` returned rc=143 but took 5.2 s, and `x86run prog & kill $!`
left the x86 program running. `x86run` was a shell script; the WebAssembly `sh` runs its last `exec` as spawn + wait, so the
signal ended the script and the stub that serves the x86 program went on as an orphan.

**Fix**: `/usr/local/bin/x86run` is now a link to the stub `/usr/lib/inksoc/inkwasi`. Run under the name `x86run`, the stub does
the script's steps itself (usage on stderr with status 2, `-h`/`--help`, `$PATH` lookup for a name without a slash, `not found` /
`no such file` with status 127, the real path as the file, argv[0] as typed), then serves the program as before. So the pid the
shell sees is the stub's, as after a real `exec` on Linux. Environment variables (`X86_ROOT`, `X86_HOT`, `X86_CPUID`, `X86_MEM`,
`X86_BRIDGE`, `X86_SYSLOG`, ...) are passed exactly as before: the script never touched them. Our own MIT C, no libc, no new
process. Options not taken: a signal-forwarding script (SIGKILL cannot be trapped, so it can never be exact); a real execve in
the WebAssembly sh (out of scope).

Also: `x86jit/tests/procipc-page.mjs` gates every signal row now (the `timeout 1 x86run sleep 5` row was report-only on #1063),
adds rows that send the signal to the pid of x86run (`timeout -s INT`, `kill -TERM/-HUP/-KILL $!`, a caught USR1), x86run's own
answers (usage, `$PATH`, 127s) and its start time. Full tables: `docs/briefs/X86-BRIDGE-SIG.md`, section X86RUN-EXEC.

| row (time ms) | native | before = #1063 head [container-Chromium] / [container-WebKit] | after [container-Chromium] / [container-WebKit] |
| --- | --- | --- | --- |
| `timeout 1 x86run sleep 5` | rc=143, ~1020 | rc=143, 5265 / 5386 | rc=143, 1281 / 1145 |
| `timeout -s INT 1 x86run sleep 5` | rc=130 | rc=130, 5075 / 5091 | rc=130, 1029 / 1020 |
| `x86run sleep 5 & kill -TERM / -HUP / -KILL $!` | GONE | LEFT (orphan), ~5150 | GONE, ~1040 |
| `x86run sh -c 'trap ... USR1; while ...' & kill -USR1 $!` | GOT-USR1 rc=4 | none (60 s, orphan loops) | GOT-USR1 rc=4 |
| signal rows matching native | | 3/9 / 3/9 | **9/9 / 9/9** |
| procipc rows under x86run | 32/32 | 22/32 (gate 20/20) | 22/32 (gate 20/20) |
| x86run answers (usage, `$PATH`, 127s) | | same | same |
| x86run start, ms/run, lower = better | | 100 / 116 | **74 / 82** (-26 % / -29 %) |

CI on head 1f79709: X86-M3 52301780808 green (both browsers: 9/9 signal rows, x86run answers OK, gate 20/20, 22/32; x86run start 44/42 ms [CI-Chromium], 43/42 ms [CI-WebKit]), X86-MATRIX 52301575278, Linux test 52301575356, TIDY 52301575261 green.
CI on 3f4e090 (same code, before the test's answers row): X86-M3 52297807715 green (both browsers: 9/9 signal rows, gate 20/20, 22/32; m3-inkshell,
remote-node, 7zzs, x86setup green; "static hello" start 60 -> 32 ms [CI-Chromium], 43 -> 35 ms [CI-WebKit] vs #1063 run
52243564681, different runners), X86-MATRIX 52297526042, Linux test 52297526059, TIDY 52297525848 green.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
