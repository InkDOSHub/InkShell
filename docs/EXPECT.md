# What to expect from InkShell

One page for new users: what works well, what does not, why Safari can close the tab, and what to keep with Export.
Details and numbers: [LIMITS.md](LIMITS.md). Which engine runs a command: [PATHS.md](PATHS.md). How it works inside: [ARCHITECTURE.md](ARCHITECTURE.md).

InkShell is real Alpine Linux in a browser tab. It is a full Linux shell, but it is still a web page: the browser decides
how much memory, storage and time in the background it gets.

## Works well

- The shell and everyday tools: `ls`, `grep`, `sed`, `awk`, `sort`, `jq`, `git`, `python3`, `vi`, `nano`, `make`.
- Installing programs with `apk add` (Alpine's packages). A download that is cut continues where it stopped.
- Your files: `~` and `/data` survive reloads, a closed tab and a closed browser.
- Files from the device: the Files button, or `/mnt` after Mount.
- Working offline after the first start (on Safari as a Home Screen app, or in a browser with a service worker).
- macOS habits: `open`, `pbcopy`, `pbpaste`, `man`, `ssh`, `say`, `sw_vers`.

## Slower than a computer

- Speed depends on which build runs a program ([PATHS.md](PATHS.md)); short commands feel normal either way:
  - **Fast: the WebAssembly programs of the catalog** (`apk add NAME`: python3, git, sqlite, jq, gzip, zstd...): about 3.5x
    slower than native on average; compression and sorting about 1.1-1.2x [iPhone, catalog Python, 20/12, see LIMITS].
  - **Slow: programs inside the emulated Linux** (BusyBox tools, shell loops, Alpine packages): about 20-70x slower than
    native for CPU-heavy work (shell loop 68x, awk 37x) [CI]. Prefer the WebAssembly build when there is one.
- x86-64 programs (`x86run`) work for a growing list of programs (7-Zip, BusyBox, python3), much slower than natively;
  there is no measured ratio for users yet. 64-bit only for now. Windows programs (Wine) are not supported before 1.0.
- 3D: Vulkan programs draw through the page's WebGPU. OpenGL apps in windows draw on the CPU by default (slow);
  `zink PROGRAM` runs one on Zink, OpenGL over Vulkan on WebGPU, about 2x the frame rate in one test (see LIMITS).

## What a web page cannot do

- **Nothing runs with the screen locked or the tab hidden on iPhone and iPad.** iOS pauses the page; a long job
  continues when you come back, if Safari kept the tab.
- No `ping` with ICMP (`ping HOST` times a TCP connection instead and says so), and no incoming connections (you cannot
  run a server others reach directly).
- No native iOS apps inside, and no other cameras than what the browser gives.

## Why the tab can reload by itself

On iPhone and iPad, Safari closes a tab that uses too much memory, together with what the other open tabs use, and
it does so more often while the tab is in the background. In one test on an iPhone (27/12), Safari had closed the tab
during a 25-minute pause in the background.

When that happens, InkShell starts Linux again (about 2-3 s):

| Kept | Lost |
|---|---|
| your files in `~` and `/data` | programs that were running |
| the command history | what was only in memory (an unsaved editor buffer) |
| the folder you were in | |

To lose less: save files before switching apps for a long time, close other heavy tabs, and if it happens often,
choose a lower Memory setting (the page suggests it after a drop). A lower setting may help; it is not a guarantee.

## Keep a copy with Export

Safari may erase a site's data after about 7 days without use. Open InkShell from the Home Screen (it helps Safari keep
the data) and Export often: menu (three lines) > Export saves a folder as a `.tar`; Import puts it back in one step,
also on another device.

## Report a problem

[Issues](https://github.com/Inkterminal/InkShell/issues): say the device, the iOS version and the browser.
