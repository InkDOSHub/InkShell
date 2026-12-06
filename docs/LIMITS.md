# What this terminal is for

InkShell runs real Alpine Linux (the unkernel engine: a Linux kernel compiled to WebAssembly) inside a browser tab.
It is a full Linux shell, but it is a web page: the browser decides how much memory, storage and CPU it gets.
This page lists what fits and what does not, with numbers measured in CI (WebKit, the engine of Safari on iPad and iPhone).
Numbers marked [CI] come from GitHub Actions runners; a real iPad/iPhone can be faster or slower.

## Fits well

| Work | Why it fits | Measured |
|---|---|---|
| Shell, scripts, text tools (grep, sed, awk, sort, jq) | small programs, small files | boot to prompt 0.9-1.0 s; 200 program starts 0.26 s [CI] |
| Editing and small builds (vi, python3, make on small projects) | CPU work is slower than native but short | python3 starts in about a second [CI] |
| Installing packages (`apk add`) | downloads continue by themselves when the connection drops | 240 MB download over a relay cut 9 times: continued 9 times, file intact, 6.5 MB/s [CI] |
| Files up to a few hundred MB in `~` | /data lives in the browser's private file system (OPFS) on Safari | 1 GB in ~: page memory 0.7-1.0 GB, write 18-31 MB/s, sha256 32-145 MB/s [CI] |
| Reading big files from the device (`/mnt`, Files button) | read in slices, never copied whole into memory | 2 GB file: sha256 at 44 MB/s, matches native [CI] |
| Keeping your work | files survive reloads, a killed tab and closing the browser | killed tab: synced file and a file written 3 s before (no sync) both kept [CI] |

## Slow or limited

| Work | Limit | Measured |
|---|---|---|
| CPU-heavy work (compressing, compiling big projects, long loops) | about 20-70 times slower than the same machine natively | shell loop 68x, awk 37x, `gzip -1` of random data ~1 MB/s (37x) [CI] |
| The default BusyBox tools | the WebAssembly versions are much faster on big data; gzip, grep, sort and sha*sum switch to them by themselves at first use, others with `apk add` (run `bench` to compare) | iPad: grep 480x, sort 50x, gzip 12x, sha256 2.5x faster than BusyBox [iPad-real] |
| Disk writes | about 2x native for plain writes, more for small random ones | 100 MB of zeros 1.8 s (1.7x) [CI] |
| Memory | Linux gets 320 MB of RAM on Safari (Chrome/Edge: 1024 MB on an 8 GB+ computer, 512 MB on a phone) plus swap (zram + a swap disk in browser storage) | memtest 600 MB on 384 MB RAM passes; Settings > Memory > Test memory checks your device |
| Storage | the browser decides how much the site may keep (Safari: a share of the device's free space; CI: about 1 GB). Linux shows only what the browser allows as free; past it you get `No space left on device` and everything keeps working | CI room for /data: 362 MB [CI] |
| Writing near the storage limit | slower while the disk is almost full | 4-14 MB/s [CI] |
| Long downloads | the free relay closes a session after some hundred MB; `wget` and `apk` continue where they stopped (`wget -O -` to a pipe cannot continue) | |

## Does not fit

- Servers reachable from outside: programs listening on a port are reachable only from inside the terminal (`127.0.0.1`).
- Desktop apps, 3D graphics, GPU work.
- Work that needs many GB of RAM at once (large databases, big compiles with high parallelism, machine learning).
- Files bigger than what the browser lets the site store (check with `cat /run/inksoc-room`).
- A session that keeps running when the tab is closed or the device sleeps: programs stop; files stay.

## Keep in mind

- Safari may erase a site's data after about 7 days without use: Export often, or add InkShell to the Home Screen.
- One tab owns the saved disk; a second tab gets a copy in memory.
- After the first start the page, the kernel and big programs (python3) are kept in this browser: later starts do not download them again and the terminal opens without the network (programs that need the internet still need it).
- Settings > Data > Erase removes the saved disk (both storages) and starts a clean one.
