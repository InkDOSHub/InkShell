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

## gfxtest (items ICD-VKWIN, ICD-WIN-DEFAULT, 22/12): `?vkwin=` and `?jittail=2` on the iPhone

One command, `sh /run/gfxtest`, 1 to 3 minutes. The page puts it in the guest's `/run` (RAM) only with `?vkwin=` or `?jittail=`. Close other InkShell tabs first.

| Test | Address | Then paste |
|---|---|---|
| A. windows of 256 KiB, 1, 2 and 4 MiB | `https://hub.inkdos.workers.dev/InkShell/?vk=1&data=0&ukworker=1&vkwin=4` | `sh /run/gfxtest` |
| B. the same with GZDoom, when it is installed | `https://hub.inkdos.workers.dev/InkShell/?vk=1&wl=1&vkwin=4&ukrestore=0` | `sh /run/gfxtest` |
| C1. tail calls off | `https://hub.inkdos.workers.dev/InkShell/?vk=1&data=0&ukworker=1&jittail=0` | `sh /run/gfxtest` |
| C2. tail calls on (last) | `https://hub.inkdos.workers.dev/InkShell/?vk=1&data=0&ukworker=1&jittail=2` | `sh /run/gfxtest` |

- **A, C1 and C2 do not touch the saved Linux.** `data=0` opens no saved disk, no swap file and no saved session, and never saves one. Checked in Chromium by comparing every OPFS file and setting before and after, the tab being killed included. `ukworker=1` keeps the engine in a Worker, as on Safari's normal page.
- **B uses the saved Linux**, because the game is there. GZDoom's settings, saves and caches go to `/run` (RAM): after a run in Chromium only the shell's own history had changed. It never installs the game. `ukrestore=0` starts fresh and saves no session: a session saved before (programs left running) is lost, the files are not.
- **Way back:** open the normal address. A page with `?vkwin=` or `?jittail=` does not change the remembered `?vk=1&wl=1` choice.
- **The windows** take turns of half a second in an order that changes every round. "game" shows each frame before the next one starts, as games do; "free" only submits. Less time per frame is better; "better in N of M" near half means no difference. "in flight" is how many submits were sent until the GPU was done with one: if it grows with the window, so does the input lag.
- **C2 may close the tab** (IPAD-JIT, 13/12: tail calls killed the iPad's tab). That is the result. Such a crash leaves no "last start failed" mark, so it does not lower the memory setting.
- **Tail calls:** compare the `cpu` lines of C2 with C1's (less is better). They are two page loads, so differences under about 15% need a repeat. The `wasm tail calls` line counts what the engine really compiled; it is also in `cat /run/inksoc/jittail`.
- The last line says which parts worked: `RESULT OK`, `RESULT PARTIAL: graphics did not run (no usable WebGPU), processor OK` (the reason is in the `load` line; the `cpu` and tail-call lines still count) or `RESULT FAIL`.
- CI: `tests/gfxtest.mjs` (workflow GFXTEST) opens A, C1 and C2, read from this table, in Playwright's WebKit, which has no WebGPU.

## Tail calls on the iPad (item JITTAIL-IOS, 22/12): `?jittail=auto`

WebAssembly tail calls make the engine faster (owner's iPhone, Safari 27.3: 12-27% less CPU time), but on 13/12 they closed the iPad's tab 2.2 s into every start (iPadOS 27.2.1, IPAD-JIT). **They are still off for everybody.** This asks the iPad if they can be on. Close other InkShell tabs first; once in Safari, once in XeOS.

| Step | Address | Then paste |
|---|---|---|
| 1 | `https://hub.inkdos.workers.dev/InkShell/?data=0&vk=1&ukworker=1&jittail=auto` | `sh /run/gfxtest` |
| 2, only if the tab closed | the same address again | `cat /run/inksoc/jittail` |

- **Read the `wasm tail calls` line.** `ON ... the page chose on: browser version 27.3` and `RESULT` at the end = the iPad is fine with them. `OFF ... this browser is version 27.2` or `does not say its version` = not tried, and why.
- **If the tab closes**, that is the answer. Step 2 must then say `OFF ... the page died while Linux was starting` (or `running`) and work normally.
- **The saved Linux is not touched** (`data=0`, as in gfxtest). A crash stores one small setting, `inkshell-tails`; the memory setting stays as it is.

**Who runs with tail calls off, and why** (rules in `app/start-safety.js`, `tails`; the default is the constant `TAILS_IOS`):

| Device | Tail calls today | With `?jittail=auto`, or once `TAILS_IOS` is true |
|---|---|---|
| iPhone / iPad, `Version/` 27.3 or newer | off | **on** |
| iPhone / iPad, older version | off | off: the iPad on 27.2.1 crashed |
| iPhone / iPad app that sends no `Version/` (an app's own web view may not) | off | off: its version cannot be known |
| iPhone / iPad where a page died with them on, starting or on the screen | off | off until the browser version changes |
| iPhone / iPad where Linux had no prompt 60 s after the kernel began, and the page was reloaded | off | off until the browser version changes |
| Mac, PC, Android | the engine chooses | the engine chooses |

- `?jittail=0` (off) and `?jittail=2` (on) win over all of this, on any device.
- A tab closed in the background does not count, while starting or running: iOS does that every day to free memory. A tab closed on the screen for lack of memory does count, because the page cannot tell the two apart; the cost is only speed.
- CI: `tests/jittail-ios.mjs` (workflow JITTAIL-IOS) kills the page's process, in WebKit and Chromium, with an iPad's user agent. CI is not an iPad: whether tail calls crash there is only known on the device.

## The lab: a list of tests with one tap (`?lab=1`, item WEBKIT-LAB)

Open `https://inkdoshub.github.io/InkShell/?lab=1` on the device, close other InkShell tabs, plug it in, tap **Start** and leave the page on the screen. The page reloads between tests. At the end tap **Copy** and paste the text; **Clear** deletes what the lab stored.

| Address | List |
|---|---|
| `?lab=1` | the full list, about 15 minutes: Alpine's own programs with JIT1 (`default` in the report: `?jit2=0`), `?jit2=1` and JIT1 with `?jittail=auto` (three starts each, in turns), realbench with default and `?jit2=1` (two starts each, two rounds per start), `gfxtest` twice |
| `?lab=short` | each of them once |

- **Alpine's own programs** (gzip, python3, sqlite3, 7zz, tcc; `apk add --native`, into RAM, needs the network) and BusyBox (shell, awk, grep, sort) are what the engine's JIT runs. realbench mostly runs the WebAssembly catalog, which the browser compiles: it shows whether something got worse, it does not judge the JIT.
- **realbench without its `build` step:** clang needs about 155 MB of room, and with the lab's disk in memory a Linux of 320 MB (Safari's default) does not have it. The report says so for that test; its totals compare only with others without `build`.
- **Report:** ms, smaller is better; median, lowest and highest. The first run after each start is listed apart. The shell runs 24 times per start and every time is listed in order. On an iPhone or iPad `default` has tail calls off (the report says so), so `jittail` against `default` is on against off. `engine proven` = `uname -v` names another kernel with `?jit2=1`.
- **A tab that the browser closes** is counted: the test runs once more, then it is "tab ended twice" and not run again with that setting. The 4th death stops the list.
- **Not touched:** the saved Linux (`data=0`), the settings and marks in localStorage (the page sees an empty one; only `inkshell-lab` is written). Programs the lab put in the browser's cache are deleted at the end.
- **Do not trust** a test marked "the page was hidden": the browser slows down a page that is not on the screen.
- `?jittail=auto` changes something on an iPhone/iPad only; elsewhere the report says it is the same engine as the default.
