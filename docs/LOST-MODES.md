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
- **Programs** take part when linked with `$MODES` (`tools/wasm-tools/build.sh`): `zip`, `unzip`, `patch`, `tar`, `gzip`, `bzip2`, `zstd`, `xz`.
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

`tests/lost-modes.mjs` (workflow `lost-modes`): 36 checks, as root and as a normal user. On the page and programs from before: 0 pass.
A rebuild: `sh tools/wasm-tools/build.sh zip` with `WASI_SDK`, `WORK`, `OUT`; give `$OUT` as the second argument of the test.

## Left

`git` and `python3` (`$MODES` on their link line, one at a time), and `sed -i`, which loses the owner.
