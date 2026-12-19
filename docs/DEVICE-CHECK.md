# inkcheck: a reliability score for your device

`inkcheck` is a guest command (`/usr/local/bin/inkcheck`, a `sh` script shipped in `overlay.tar`) that runs a fixed checklist and prints a score.
Run it on the real iPad or iPhone to get a reliability percentage that CI (WebKit on a Linux runner) cannot give.

## Usage

| Command | What it does |
|---|---|
| `inkcheck` | steps 1-9 once, then step 10 (writes a marker and test files) |
| `inkcheck --rounds 3` | steps 1-9 three times (1 to 10 rounds), then step 10 |
| `inkcheck --after` | run after reloading the page: checks that the marker and files survived and that the boot is new |
| `inkcheck --device "iPad Air M2"` | label for the log line (the guest cannot read the browser's user agent; it logs `uname` and RAM) |

Environment knobs: `INKCHECK_BIG_MB` (big-file size, default 200), `INKCHECK_MEM_MB` (allocation size, default 150).

## The checklist

| # | Step | OK means |
|---|---|---|
| 1 | boot reached | `/proc/uptime`, kernel version, home writable |
| 2 | 1 MB file | written, `sync`, read back, sha256 equal |
| 3 | edit and save | `sed -i`, append, rename, read back |
| 4 | `apk add` + run | installs `lua5.4` (small WebAssembly program) and runs it; SKIP without network (or if not root and not installed) |
| 5 | WASM vs BusyBox | installed WebAssembly `sort`/`grep`/`sha256sum`/`lua5.4` print the same as BusyBox; SKIP if none is installed yet |
| 6 | pipe + find | `find`, `xargs`, `grep`, `sort`, `ls` in pipes on a 21-file tree |
| 7 | big file | 200 MB written in chunks in the home disk, read back with sha256, deleted; SKIP if free space < 2 x size (400 MB) |
| 8 | offline | a network probe (`wget`, killed after 10 s) returns "up" or "down" and never hangs |
| 9 | memory | ~150 MB allocated and freed in one process, the shell still answers; SKIP if RAM + swap is too small |
| 10 | persistence | marker, 256 KB random file and an edited file saved; after a page reload `inkcheck --after` verifies them (marker, new boot id, data sha, edited file, boot) |

Each step runs as its own child process under `timeout` (a stuck step is killed and counted FAIL), prints `OK`, `FAIL` or `SKIP`, its time in ms and a short reason.
SKIP is counted separately and is not part of the percentage. Ctrl+C stops the run and removes the temporary files.
The shell history is shown as an information line in `--after` (not scored: the shell decides when it saves it).

## Output

```
[ 2] OK   1 MB file            412 ms  1 MB written, synced, read back, sha256 3f2a... matches
...
SCORE: 8/9 OK (88%)
INKCHECK 8/9 OK (88%), 1 skipped, 1 failed | iPad Air M2, Linux 6.x aarch64, RAM 320 MB | 2026-12-10 09:00 UTC | 41 s | 1 round(s)
now reload the page and run:  inkcheck --after
```

After the reload, `inkcheck --after` prints its own score and `overall (before + after reload)`.
Every run appends one line to `~/.inkcheck.log` (date, device, mode, score, per-step status and ms).

## CI

`tests/dev-check.mjs` + `.github/workflows/dev-check.yml` [CI-WebKit]: boot the page without network, `inkcheck --rounds 1` (20 MB big file, 64 MB allocation), reload, `inkcheck --after`; the SUMMARY lists both scores. Hard checks: no hang, steps 1, 2, 3, 6, 8, 10 OK, every `--after` step OK.

## RAM-BIG check (owner 19/12): big Linux RAM, page memory stays bounded

Paste in the terminal on the iPhone or iPad. 3 laps of work (writes 300 MB in ~, deleted at once), each step OK/FAIL, then `roomtest`: tap Start; after the tab closes and reloads, run `roomtest` again and tap x: its yellow line says how much memory the page could still take (bigger is better). Page use = tab limit (iPhone 17 Pro Max 1984 MB, iPad A16 3008 MB) - that room.

```
n=0; ok=0; R=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo); t(){ n=$((n+1)); if ( eval "$2" ) >/tmp/rc.log 2>&1; then ok=$((ok+1)); echo "OK   $1"; else echo "FAIL $1: $(tail -c 150 /tmp/rc.log)"; fi; }; echo "RAM do Linux: $R MB"; t "RAM grande (iPhone ~1000, iPad ~1750)" '[ $R -ge 950 ]'; for v in 1 2 3; do echo "--- volta $v de 3"; t "arquivo 100 MB: escrever e ler 2x com sha igual" 'dd if=/dev/urandom of=$HOME/rc.bin bs=1M count=100 2>/dev/null && a=$(busybox sha256sum $HOME/rc.bin | cut -c1-64) && b=$(sha256sum $HOME/rc.bin | cut -c1-64); rm -f $HOME/rc.bin; [ -n "$a" ] && [ "$a" = "$b" ]'; t "memtest 90% da RAM" 'memtest $((R*9/10))M | grep -q "memtest OK"'; t "pipe de 300 MB" 'dd if=/dev/zero bs=1M count=300 2>/dev/null | sha256sum | grep -q ^17a88af8'; t "200 programas curtos" 'i=0; while [ $i -lt 200 ]; do /bin/true || exit 1; i=$((i+1)); done'; done; echo "=== SUMMARY === $ok/$n OK, RAM $R MB"; free -m | sed -n 2,3p; roomtest
```
