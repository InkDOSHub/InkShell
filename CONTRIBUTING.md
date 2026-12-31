# Contributing to InkShell

Thanks for helping. InkShell is one app of [InkDOS Hub](https://github.com/InkDOSHub/inkdoshub.github.io); its [Code of Conduct](https://github.com/InkDOSHub/inkdoshub.github.io/blob/main/CODE_OF_CONDUCT.md) and [security policy](https://github.com/InkDOSHub/inkdoshub.github.io/blob/main/SECURITY.md) apply here too. For a bug, open an [issue](https://github.com/Inkterminal/InkShell/issues) with your device, system version and browser, and what `inkcheck` prints. Please attach no private files.

## What it is

InkShell is a web page that runs Linux. There is no server part and no build step: the files in this repository are what the browser loads.

```mermaid
flowchart LR
  page["The page<br>index.html, app.js, app/"] --> engine["Engine glue<br>unkernel.js, uk-*.js"]
  engine --> linux["Linux kernel and Alpine<br>vendor/unkernel/"]
  linux -->|"python3, grep, sh ..."| bridge["WebAssembly programs<br>inkwasi.js, wasi.js"]
```

- **The page** draws the terminal, the menus and the settings.
- **The engine glue** starts the Linux kernel, which is compiled to WebAssembly, and gives it a disk, memory and a network.
- **WebAssembly programs** are faster builds of common tools. Linux starts them, but they run beside it in the browser.

[ARCHITECTURE](docs/ARCHITECTURE.md) explains all of it and why. Read its section 2 first.

## Run it

```sh
git clone --depth 1 https://github.com/Inkterminal/InkShell.git
cd InkShell
python3 -m http.server 8000
```

Open `http://localhost:8000/` in Chrome or Edge 137 or later, or Safari 27. After a change, reload the page. If you still see the old version, raise the file's `?v=` number (see "Version numbers").

## Run a test

You need Node 22 or later. Start with one that needs nothing else and takes a second:

```sh
node tests/inkwasi-fail.mjs
```

Most tests open a real browser:

```sh
npm i --no-save --no-package-lock playwright@1.65.1
npx playwright install chromium
BROWSER=chromium node tests/echo-nl.mjs
```

Every test starts with a comment that says what it checks and how to run it, and ends with `=== SUMMARY ===` and the result. `BROWSER=webkit` is the closest thing to Safari on a computer.

## Where things are

| You want to change | Open |
|---|---|
| how the page looks: menus, panels, colors | `index.html`, `app/terminal.css`, `app/settings.css`, `app/files.css` |
| the terminal, find, the key bar | `app/terminal.js`, `app/keys.js` |
| settings: memory, cores, swap, network, update, erase, the memory test | `app/settings.js`, `app/memory-plan.js`, `app/update.js`, `app/erase.js`, `app/self-test.js` |
| the Files panel, upload, export, the Store, mounted folders | `app/files.js`, `app/file-transfer.js`, `app/store.js`, `app/mounts.js`, `app/mount-changes.js` |
| what the page does for `open`, `pbcopy`, `say`, `roomtest` | `app/mac-commands.js`, `app/roomtest.js` |
| the test lab, `?lab=...` | `lab.js`, `app/lab-store.js` |
| what happens after a failed start or a closed tab, and the notices | `app/start-safety.js`, `app/notices.js` |
| what the page does with a message of the engine | `app.js` |
| the start of Linux, step by step | `unkernel.js` (`begin()`) |
| its disks and swap; deleting an old saved session (SESSION-OFF) | `uk-disk.js`, `uk-session.js` |
| its kernel options and console | `uk-kernel.js` |
| which files, browser and address switches it uses | `uk-env.js` |
| the network | `uk-relay.js`, `relaymux.js`, `relay/` |
| reading files of Linux from the page, folders of the device under `/mnt` | `uk-files.js`, `mnt-fs.js` (starts here), `mnt-list.js`, `mnt-folder.js`, `mnt-overlay.js`, `mnt-store.js`, `mnt-common.js` |
| how WebAssembly programs run | `uk-programs.js` (set-up, Store), `inkwasi.js` and `inkwasi-*.js` (page side; the list is at the top of `inkwasi.js`), `wasi-worker.js`, `wasi.js` and `wasi-*.js` (program side; the list is at the top of `wasi.js`) |
| offline use | `sw.js` |
| windows and graphics | `wl.js`, `uk-graphics.js` |
| measurements and what the page knows about the device | `uk-measure.js` |
| the monitor panel, `inkvideo`, `dl`, `js` | `monitor.js`, `inkvideo.js` (the command; `inkvideo-read.js` and `inkvideo-write.js`: the files), `dl.js`, `js.js` and `js-modules.js` |
| commands and files added to Alpine | `overlay/`, then run `sh overlay/build.sh` |
| the WebAssembly builds of tools | `tools/wasm-tools/` |
| a test, or when it runs | `tests/`, `.github/workflows/` |

[LIMITS](docs/LIMITS.md) lists what does not work and why. The [code map](docs/graph/SUMMARY.md) lists every file with its main functions.

The files in `app/` are plain scripts, not modules: they share their top-level names, as if they were one file. `index.html` loads them in order and `app.js` last. Code that runs while the page loads can only use names of its own file and of earlier files; code inside a function can use all of them.

**Please do not edit `vendor/`.** It holds other projects' files. Changes to the engine are made by the `tools/patch-unkernel-*.mjs` scripts, and `sh tools/vendor-unkernel.sh --check` proves that the files match them.

## Code rules

1. Lines have at most 160 characters. The formatter breaks them at 120 where it can.
2. A function has at most 100 lines, better 60. If a function only holds others, say so in one line above it.
3. Names say what a thing is. A comment says why, in one or two lines.
4. No GPL code in the files the page loads. GPL programs are separate, with source and license in [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES.md).
5. No secrets and no personal data.

```sh
node tools/style.mjs setup          # once
node tools/style.mjs check          # what your branch changed against main
node tools/style.mjs format FILE    # format a file
node tools/style.mjs big            # served files over 600 lines, functions over 100 (a report, never red)
```

Older files do not follow the rules yet. The check only refuses **new** problems, so you do not have to repair what was there. Do not format an old file in the same pull request as a change: formatting has its own pull requests, and `node tools/style.mjs same` proves that they do not change the code. After such a pull request is merged, add its commit to `.git-blame-ignore-revs`, so that the blame view skips it.

### The first two lines of a file

Every script that the page loads starts with `// What:` (what the file does) and `// Never:` (what it must not do). Read them before you add code to a file: if your change is under `Never:`, it belongs in another file. `node tools/check-heads.mjs` tells you which files miss them.

### Version numbers

The browser keeps files by their address, such as `app.js?v=495`. If you change a file that the page loads, raise its number everywhere it appears. A change in `app/` also raises the number of `app.js`: it is the version of the page that Settings > Update compares. `node tools/check-versions.mjs` tells you which ones are missing. When a `git merge` of main stops on conflicts, run `node tools/resolve-v.mjs`: it settles the files that conflict only in their numbers, raises the numbers along the chain of imports, makes `overlay.tar` and `SERVED.sha256` again, and lists the files with real conflicts. Solve those, `git add` them and run it once more.

## Pull requests

1. Start a branch from `main`. One purpose per pull request, and the smallest change that does it.
2. A fix comes with a test that fails without it. A claim about speed or memory comes with numbers from before and after.
3. Write what was wrong, what changed and what you did not test.
4. GitHub runs the tests of the files you changed. If one fails for another reason, say which and why.
5. A maintainer reviews it and merges it as one commit.

Much of InkShell is written by AI agents under the owner's rules. Those rules and the work queue are in `CLAUDE.md`, `ROADMAP.md` and `docs/GERENTE.md`, partly in Portuguese; you do not need them to contribute.

## License

[MIT](LICENSE). Your contribution is licensed under the same terms.
