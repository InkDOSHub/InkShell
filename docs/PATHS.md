# Which engine runs a command

InkShell runs a program in one of three ways. They differ in speed and in what works, so it helps to know which one a
command uses. Details: [ARCHITECTURE.md](ARCHITECTURE.md) (sections 3.2 and 3.2a), numbers: [LIMITS.md](LIMITS.md).

| Path | What runs | How it gets there | Good for | Weak at |
|---|---|---|---|---|
| **Catalog WebAssembly** | a separate `.wasm` build of the program (about 100 of them: python3, git, clang, vim, jq, sqlite, ripgrep, ffmpeg, grep, sort, awk...; list in `overlay/etc/inksoc/wasm-catalog`) | `apk add NAME` when NAME is in the catalog; some come pre-installed. The shell runs the `.wasm` file through `binfmt_misc` and the bridge (`inkwasi`) | speed: it runs straight in the browser's WebAssembly engine, often many times faster than the same tool as an Alpine package | no threads in some builds (python3: see PY-AUTO), no `fork` |
| **Alpine package (aarch64) on the kernel's JIT** | Alpine Linux's own ARM program, the same as on a Raspberry Pi | `apk add --native NAME`, or any package that is not in the catalog; also everything in the base image (BusyBox, the shells) | everything a Linux program expects: `fork`, threads, signals, `/proc` | slower: ARM code is translated to WebAssembly at run time (JIT2) |
| **x86-64 program** | a program built for PC Linux | run the file: it goes to `qemu-x86_64` (x86 -> ARM -> WebAssembly). `x86run PROG` runs it on x86jit instead (x86 -> WebAssembly, one step) | programs with no ARM or WebAssembly build | the slowest path; 64-bit only; `x86run` covers a growing list of programs (7-Zip, BusyBox, python3). Valve's `steamcmd` runs as its arm64 build instead (`steamsetup`) |

`python3` and `python` pick their build by themselves: the WebAssembly one unless the code needs threads, asyncio,
`AF_UNIX`, `fork`, `signal.alarm`, `ctypes` or a module only the Alpine build has.

## How to tell which one a command uses

```sh
file -L "$(command -v jq)"
```

| `file` says | Path |
|---|---|
| `WebAssembly (wasm) binary module` | catalog WebAssembly |
| `ELF 64-bit ... ARM aarch64` | Alpine package on the kernel's JIT |
| `ELF 64-bit ... x86-64` | x86-64 (qemu by default, x86jit with `x86run`) |
| `POSIX shell script` | a script: look at what it runs (`head "$(command -v NAME)"`) |

A pre-installed catalog program can be a small stub until its first use, which fetches the real module once.

## Switching

- Catalog builds go to `/usr/local/bin`, which comes before `/usr/bin` in `PATH`. When both builds are installed, the
  catalog one runs; Alpine's is still there as `/usr/bin/NAME`.
- `apk add --native NAME` installs Alpine's package and skips the catalog.
- x86-64 on x86jit: `x86run PROG ARGS`; dynamic x86-64 programs need the x86-64 libraries once: `x86setup`.
