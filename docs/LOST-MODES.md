# LOST-MODES: permissions, owner and file times for WebAssembly programs

WASI has no permission bits, owner or umask, and our page answered "done" to a change of file times without doing it. So `zip` stored files
with no permissions, `unzip`, `tar`, `patch` and `gzip` lost the 755 of a script and the 600 of a private file, and gave today's date.

## Design

- **Reading:** the page writes mode, uid and gid in the 7 unused bytes (17 to 23) of the WASI file status (`putStat`, `wasi-stats.js`). No
  extra call per `stat`.
- **Changing:** requests `chmod`, `chown`, `ids`, `umask` on `/dev/inksoc` (`wasi-spawn.js`). The program's own Linux process makes the
  call: Linux decides, and its error goes back.
- **The mode of `open` and `mkdir`** is lost in wasi-libc. `compat/modes.c` lends the umask for that call, so a private file is private from
  its first moment. The umask goes to Linux only before a call that uses it.
- **File times:** `fd_filestat_set_times` and `path_filestat_set_times` are real (`wasi-paths.js`). No program is rebuilt for them.
- **Guest stub:** `tools/inkwasi/inkwasi.c` has the system calls, so `overlay.tar` changed.
- **Programs** take part when linked with `$MODES` (`tools/wasm-tools/build.sh`): `zip`, `unzip`, `patch`, `tar`, `gzip`, `bzip2`, `zstd`, `xz`, `git`,
  `python3`.
- `unzip` reads "no permission bits at all" from a Unix archive as "use the default": archives made by our old `zip` look like that.
- An old page or stub with a new program, and a new page with an old program: modes as before the change, no error.

## Measured (guest under Node, 1,000 small files, median of 6, ms, smaller is better)

| | before | now | |
|---|---|---|---|
| `unzip` | 1,167 | 1,119 | 822 and 824 Linux calls per 100 files |
| `zip` | 3,568 | 3,257 | |
| `gzip` | 3,102 | 3,347 | about 8% more: Linux really sets mode and date |
| `tar x` | 1,276 | 1,431 | about 12% more: the same, plus the owner as root |

The first version cost 24% in `unzip`. Gone since: asking twice for a new file that is not there (STAT-GONE, `wasi-stats.js`), and the umask
set and given back around every file.

## Test

`tests/lost-modes.mjs` (workflow `lost-modes`): 41 checks, as root and as a normal user. On the page and programs from before: 0 pass.
A rebuild: `sh tools/wasm-tools/build.sh zip` with `WASI_SDK`, `WORK`, `OUT`; give `$OUT` as the second argument of the test.

## git

Linked with `$MODES`, and `core.filemode` is no longer off for good: `git init` tries it, so it is on where the folder keeps permissions.
Our `git` takes a repository of any owner (native git refuses one of another user): folders of the device belong to uid 1000 while the
terminal is root, and they worked before. The link `git-upload-pack` makes `git clone` of a local folder work; `push` still needs
the native git (it wants a second process with a pipe). 1,000 small files, median of 5, ms, before and now: `add` 2,810 and 2,780,
`commit` 460 and 460, `status` 120 and 120, `clone` 3,299 and 2,930.

## python3

CPython is configured with `compat/modes.c` already linked (`b_python3`), so `os` gains `chown`, `fchown`, `lchown`, `fchmod`, `getuid`,
`geteuid`, `getgid` and `getegid`, and `shutil`, `tarfile`, `zipfile` and `tempfile` keep modes with no change of their own. The library
inside the program (wasi-vfs) gives open files numbers of its own; `page_fd()` finds the page's number by device and inode.

| ms, median, smaller is better (guest under Node) | before | now |
|---|---|---|
| start (22 each, in turns) | 112 | 111 |
| 5,000 `os.stat` | 462 | 486 |
| 1,000 files written | 2,132 | 2,179 |
| imports | 341 | 359 |

`pip install`, `pip uninstall`, `venv`, `sqlite3` and `zipfile` give the same output as before, as root and as a normal user.

## Left

`python3-sci` gets it at its next build. `sed -i` loses the owner. `os.access(file, os.X_OK)` still always says yes, and a refused call
has WASI's number (63) in `PermissionError.errno`, not Linux's.
