# Review: overlay/ scripts (CLEANUP-OVERLAY, worker W1, 22/12)

Read at main `8b07449`; line numbers are from that commit.

Status words:
- **fixed**: a test fails before the fix and passes after it.
- **seen**: run once on an x86 host with BusyBox / dash and stand-ins for the other programs. Not yet run in the guest, no test in the repository.
- **read**: found by reading only.

How the files get into the guest: `overlay/build.sh` packs `overlay.tar`; `inksoc-uk-setup DIR` copies the commands **by name** (one list, line 24). A command missing from that list is not installed.

## What each part does

| Part | What it does |
|---|---|
| `sbin/inksoc-uk-setup` | Run by the page at every boot: copies the overlay, time zone, binfmt_misc for WebAssembly, the dispatchers in `/usr/local/sbin`, mawk, network helper, zram / swap, the /data reserve, services |
| `bin/apk` | Front of Alpine's apk: catalog programs, mirror, progress, retries, `upgrade` of catalog programs |
| `sbin/python3` (= `python`), `bin/pip` (= `pip3`), `etc/inksoc/python/*` | Chooses the WebAssembly or the Alpine python per run; `sitecustomize.py` hooks `subprocess` (`inksoc_proc.py`), HTTP (`inksoc_net.py`) and pip (`inksoc_pip.py`) |
| `bin/wget`, `bin/openssl`, `libexec/inksoc-tls`, `libexec/inksoc-curl-first`, `sbin/inksoc-net` + `libexec/inksoc-net` | Downloads that continue after a drop; TLS for BusyBox wget; curl on first use; the network helper on 127.0.0.1:9417 for programs without sockets |
| `bin/inksh`, `sbin/inksoc-preinstall`, `libexec/clang-driver` | Which shell is `/bin/sh`; the everyday stubs; clang + wasm-ld as one command |
| `bin/{bench,xbench,realbench,memtest,inkcheck,roomtest}` | Speed, memory and reliability tests for the device |
| `bin/{plutil,defaults,textutil,sips,osascript,mdfind,xattr,diskutil,...}` | macOS commands on top of Linux tools or the page |
| `bin/{open,get,pbcopy,pbpaste,say,afplay,screencapture,caffeinate}` | Ask the page for something with a terminal escape |
| `bin/{inksoc-help,man}` | `help` and manual pages |

## Fixed

| Item | Files | What was wrong | Tests |
|---|---|---|---|
| APK-OPTS (#785) | `bin/apk` | `-s` really changed catalog programs; `--root` ignored; `info -e` / `-L` said yes to programs not installed; Ctrl+C left a loop and `/tmp/.apk-*` | `tests/apk-opts.mjs` |
| KEEP-FILE (#785) | `bin/plutil`, `defaults`, `textutil`, `sips` | The user's file could be overwritten, cut or emptied | `tests/keep-file.mjs` |
| WGET-KEEP (#785) | `bin/wget` | An older file with the same name was "continued"; `-qO-` could send bytes twice; `-qO FILE` never resumed | `tests/wget-keep.mjs` |
| BENCH-STOP (#785) | `bin/bench`, `xbench`, `realbench`, `memtest`, `osascript` | Ctrl+C or a closed tab did not stop them or left data; a program that fails at once counted as fast | `tests/bench-stop.mjs` |
| PING-ARGS (#785) | `bin/ping` | `ping HOST -c 3` refused; a server that closes the connection ended ping; `-w` was no deadline | `tests/ping-args.mjs` |
| PY-PROC (next PR) | `inksoc_proc.py`, `wasi.js` | `subprocess`: a file or another program's pipe as stdin / stdout failed; more than a pipe of data hung; `timeout=` ignored with captured output | `tests/py-proc.mjs` |
| MAC-SMALL (next PR) | `bin/osascript`, `caffeinate`, `shasum`, tar dispatcher in `inksoc-uk-setup` | `osascript` did not work with no terminal, nor with BusyBox awk (offline, before mawk is installed), and hid the exit code of `do shell script`; `caffeinate` ended only with its `sleep`; `shasum -c` did not find the algorithm; `tar` ignored Alpine's GNU tar | `tests/mac-small.mjs` |

`tests/overlay-guest.mjs` runs 19 cases of the five #785 items in the guest.

## Open, by effect on the user

| # | Where | What | Status |
|---|---|---|---|
| O1 | `sbin/python3` | Imports such as `requests`, `smtplib`, `ftplib`, `socket.create_connection` and `-uc CODE` stay on the WebAssembly python, where sockets cannot work. `-m venv` fails at `ensurepip` (seen in the guest). A script from stdin and `getpass` work in the guest | seen |
| O2 | `inksoc_proc.py` | `run(['true'], input=BIG)`: writing to a program that already ended kills python (SIGPIPE) instead of raising BrokenPipeError. Needs a new call in the guest stub | seen in the guest |
| O3 | `inksoc_net.py` | `settimeout` after connect, `makefile('wb')`, `recv` flags and `getpeername` do not behave as in a real socket | seen |
| O4 | `libexec/inksoc-net` | The connection to the server stays open after the program has gone | seen |
| O5 | `bin/osascript` | `if`, number and string comparison, comments differ from macOS | seen |
| O6 | `sudo` | The guest uses the engine's own `/usr/bin/sudo` (`bin/sudo` of the overlay is not installed): `sudo -E` is refused | seen in the guest |
| O7 | `bin/xattr`, `mdfind`, `diskutil` | `xattr -r` is not recursive; `mdfind -count` prints the names instead of the number (seen in the guest); some disk names | seen |
| O8 | `bin/open`, `qlmanage` | Several files: only the first is shown | seen |
| O9 | `bin/inksoc-help` | `help inkdos-setup` would start the installer (help runs `CMD --help`); the text says two things about which shell is `/bin/sh` | seen |
| O10 | `bin/openssl` | `s_client`: options in another order are read wrong | seen |
| O11 | `bin/inkcheck` | Two runs at the same time share `~/.inkcheck/tmp` | seen |
| O12 | `bin/roomtest` | `--stop` leaves `/run/roomauto`: a new `--auto` in the same boot does nothing | read |
| O13 | `bin/textutil` | RTF written by TextEdit comes out garbled | seen |
| O14 | `bin/man` | `man -k WORD` looks for a page called `-k` | seen in the guest |

Checked and dropped (no bug in the guest): `md5` with the caller's variables, `inksh busybox` in the normal case.

## Duplicates and files that look unused

| Where | What | Proposal |
|---|---|---|
| `sbin/python` = `sbin/python3`; `bin/pip` = `bin/pip3` | Same bytes twice | Links made by `inksoc-uk-setup`; saves about 4.5 KB in the guest. Low value, with the next change of these files |
| `etc/inksoc/start`, `sbin/inksoc-store`, `bin/df`, `bin/sudo`, `etc/motd`, `etc/hostname` | From the x86 engine; `inksoc-uk-setup` does not copy them as commands. `etc/inksoc/start` does reach the guest, with the folder | Not proven dead. To check before removing: the store path in `unkernel.js`, `bench/` and the tests |
| `bench`, `xbench`, `realbench` | Three clocks and three install lists with the same idea | Keep: `xbench` and `realbench` must run alone on a-Shell and macOS |
