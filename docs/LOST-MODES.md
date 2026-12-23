# LOST-MODES: permissions, owner and file times for WebAssembly programs (handover, work in progress)

WASI has no permission bits, owner or umask, and our page answered "done" to a change of file times without doing it. So `zip` stores files with no
permissions, `unzip`, `patch` and `git checkout` lose the 755 of a script, and `tar x` gives today's date.

## Design
- **Reading:** the page writes mode, uid and gid in the 7 unused bytes (17 to 23) of the WASI file status (`putStat`, `wasi-stats.js`). No extra call per `stat`.
- **Changing:** requests `chmod`, `chown`, `ids`, `umask` on `/dev/inksoc` (`wasi-spawn.js`). The program's own Linux process makes the call: Linux decides, and its error goes back.
- **File times:** `fd_filestat_set_times` and `path_filestat_set_times` are real now (`wasi-paths.js`). No program is rebuilt for them.
- **Guest stub:** `tools/inkwasi/inkwasi.c` has the new system calls, so `overlay.tar` changes.
- **Programs** take part when linked with `$MODES` (`tools/wasm-tools/build.sh`, `compat/modes.c`). So far: `zip`, `unzip`, `patch`.
- `unzip` reads "no permission bits at all" from a Unix archive as "use the default": archives made by our old `zip` look like that.

## Measured in the guest under Node (not in a browser, not on a device)
| Check | Result |
|---|---|
| zip + unzip of 755, 600, a 750 folder and a link, as root and as a normal user | modes and the 2001 date come back |
| `patch` on a 755 and on a 600 file | mode kept |
| a normal user: chmod or chown of root's file, giving a file away, `unzip -X` of root's file | refused by Linux (EPERM); `unzip` says so and the file stays the user's |
| missing file, bad descriptor | ENOENT, EBADF |
| umask set by a program | read back |
| archive from our old `zip` | 644, not 000 |
| old page or old stub + new programs | modes and times as before the change |
| new page and stub + old programs | modes as before; times are right (that part is the page's) |

1,000 small files, median of 6, two runs each, ms (smaller is better):

| | before | now |
|---|---|---|
| `unzip` | 1,179 / 1,064 | 1,380 / 1,393 (**about 24% slower**: more calls per file; not yet reduced) |
| `zip` | 2,167 / 1,970 | 2,110 / 1,911 |
| `tar x` (only the times are new) | 1,051 / 1,068 | 1,150 / 1,197 |
| `git checkout` (git not rebuilt) | 1,526 / 1,524 | 1,448 / 1,589 |

## Missing
1. Reduce the cost in `unzip`, or accept it (for example one request for mode and times together).
2. `?v=` of every changed served file and its importers (`wasi-*.js`, `wasi.js`, `inkwasi*.js`, workers, `unkernel.js`, `app.js`, `overlay.tar`); `node tools/style.mjs`, `check-versions`, `check-heads`.
3. A CI test that ends in `=== SUMMARY ===`, made from `tests/lost-modes/` (today they only print). File times: their own commit and test, in the same PR.
4. The release: a new TAG in `wasm-tools.yml` for `zip unzip patch`, then sha256, size and url in the catalog; check THIRD_PARTY_LICENSES; an entry in LIMITS.
5. The same for `git`, `gzip` and `python3`, one at a time (`$MODES` on their link line); `os.stat` of Python last. `sed -i` also loses the owner.
6. Seen, not repaired: a file made with `open(..., 0600)` or by compat's `mkstemp` comes out 644, because the mode argument is lost.

## How to test
Node 24, clang and wasi-sdk 33 (`WASI_SDK`, `WORK`, `OUT` set):

    sh tools/inkwasi/build.sh                          # the stub, only after a change in inkwasi.c; then build overlay.tar again
    sh tools/wasm-tools/build.sh zip unzip patch       # to $OUT
    sh tests/m3-prep.sh /tmp/m3 zip unzip tar patch python3 git
    export UK=/path/to/node_modules/unkernel           # tests run from the folder that holds node_modules
    N="node --experimental-wasm-exnref --experimental-wasm-jspi"
    $N tests/lost-modes/programs.mjs $PWD /tmp/m3 $OUT
    $N tests/lost-modes/requests.mjs $PWD /tmp/m3 $OUT
    B=/n $N tests/lost-modes/speed.mjs $PWD /tmp/m3 $OUT

For "before", give a checkout of main as the first argument and a folder prepared from it as the second, with `OLDP=1` or `B=/o`.
