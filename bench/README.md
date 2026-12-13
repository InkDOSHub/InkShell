# Tests you can run yourself

| File | What | How |
|---|---|---|
| [xeos.html](xeos.html) | What a browser gives a web terminal (XeOS against Safari): memory sharing and pressure, WebAssembly features, storage, memory ceiling, staying alive in the background, speed | open <https://hub.inkdos.workers.dev/InkShell/bench/xeos.html> in each browser, copy the summary |
| [seccheck.sh](seccheck.sh) | Read-only security check of the Linux inside InkShell (listeners, accounts, keys, startup hooks, changed programs) | in InkShell: `curl -sLo seccheck https://raw.githubusercontent.com/InkDOSHub/InkShell/main/bench/seccheck.sh; sh seccheck` |
| [realbench](../overlay/usr/local/bin/realbench) | 10 real tasks timed, the same script on InkShell, a-Shell, iSH, JSLinux, WebVM, Termux | [docs/COMPARE.md](../docs/COMPARE.md) |

Reports: [docs/SECURITY.md](../docs/SECURITY.md) (security review) and [docs/COMPARE.md](../docs/COMPARE.md) (results table).
