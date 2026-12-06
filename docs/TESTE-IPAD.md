# Hands-on test script: iPad A16 (XeOS) and iPhone Safari

Manual terminal test. Replace `[ ]` with `[x]` and fill in the table at the end.
Everything here was checked against `app.js`, `index.html`, `overlay/` and `ROADMAP.md`; what cannot be checked in the repo is marked "(not verified in the repo)".

Conventions:
- Terminal bar buttons (names from `index.html`): **Import**, **Files**, **Store**, **Mount a folder of this device**, **Save files now**, **Settings**, **About**. In the ROADMAP the menu appears as "☰" (the bar comes from the Hub: `/assets/barra.js`, not in this repo).
- Network: Settings > Network = `wisp` (default) or `No network`.
- `apk add` asks for the password (sudo): the one you created on first boot.
- External screen: iPad only. iPhone does steps 1–11 and 15–17 as far as they fit; on iPhone `/mnt` is read-only (step 12).

## Steps

1. [ ] **Open from the Hub.** Hub → Terminal icon (`/InkShell/`, on hub.inkdos.workers.dev). Expected: "Alpine Linux" bar, terminal screen; on first use it asks you to create a user and password.
2. [ ] **Boot time.** Time it from tapping the icon until the prompt appears. Cold boot (first time) and warm boot (close and open again). Write down both times. If it takes more than 1 min, write it down anyway and do not give up.
3. [ ] **Offline.** With the terminal already opened once (step 2 ok): airplane mode → reload the page. Expected: it opens and reaches the prompt without network. Files served with `?v=` (`app.js?v=`, `vendor/xterm.js?v=`) should come from the XeOS HTTP cache (immutable; not verified in the repo: the project's `sw.js` does not cache). If it does not open, write down the error screen. Then: Settings > Network `No network` should also start the terminal.
4. [ ] `uname -a` → expected `Linux inksoc 6.1.0-inksoc #1 SMP InkSoC ... x86_64`.
5. [ ] `ls /` → expected: `bin etc home usr var ...` (Alpine rootfs); `cat /etc/motd` shows "Alpine Linux 3.21 on InkSoC".
6. [ ] **Pipe and redirect.** `echo ola | tr a-z A-Z > /tmp/a.txt; cat /tmp/a.txt; ls / | wc -l` → expected `OLA` and a number.
7. [ ] **`help` and `bench`.** `help` shows the guide. `bench` runs and prints numbers (write the summary in the note field).
8. [ ] **Store.** **Store** button → pick an item (e.g. `lua5.4`, `ripgrep`, `jq`, `sqlite`) → Install. Expected: `apk add` log, a `%` bar and the text "45% · 3,2 MB/s · 12 s" (% / speed / ETA, only shown after ~2 s of data). Write down whether all 3 appear and whether the ETA matches the real time. Network `wisp` must be on. Terminal equivalent: `sudo apk add NAME`.
9. [ ] **Python.** `python3 -c 'print(1)'` → `1`. Measure the time: `time python3 -c 'print(1)'` (1st time ~0.3 s; warm ~0.07 s in CI; on the iPad write down yours). If missing, `sudo apk add python3` (or Store).
10. [ ] **sqlite3, jq, rg** (install from the Store or `sudo apk add sqlite jq ripgrep`):
    - `sqlite3 /tmp/t.db 'create table x(a); insert into x values(1),(2); select sum(a) from x;'` → `3`
    - `echo '{"a":1}' | jq .a` → `1`
    - `echo ola mundo > /tmp/r.txt; rg mundo /tmp` → `/tmp/r.txt:ola mundo` (rg with 1 file shows only the line)
11. [ ] **zip/unzip** (`sudo apk add zip unzip`): `cd /tmp && echo x > a && zip z.zip a && rm a && unzip z.zip && cat a` → `x`.
12. [ ] **Mount a folder of the device at /mnt.** **Mount a folder of this device** button → choose a folder that has 1 large file (≥ 1 GB if you have one; otherwise ≥ 200 MB). Expected: notice `[/mnt/NAME: N files, changes go back to the folder]`. On iPhone/Safari without a folder picker the notice is `read-only` (expected, not a failure).
    - [ ] `ls -l /mnt/NAME` shows the right size of the large file.
    - [ ] **Read in the middle without pulling everything:** `dd if=/mnt/NAME/BIG.bin bs=1M skip=100 count=4 2>/dev/null | sha256sum` and compare with the same slice done on the computer (`dd ... | sha256sum`/`shasum -a 256`). Expected: fast (seconds) and equal hash.
    - [ ] `sha256sum /mnt/NAME/BIG.bin` (whole file) matches the computer's hash; write down the time. It may take long; the app must not freeze or close by itself.
    - [ ] **Write back:** `echo teste > /mnt/NAME/volta.txt` and `dd if=/dev/zero of=/mnt/NAME/z.bin bs=1M count=8`. Open the device's Files app: `volta.txt` and `z.bin` (8 MB) are in the folder. You may need **Save files now**.
13. [ ] **Files / send.** **Import** sends a file to home, or to the folder open in **Files** (`ls ~`). **Files** opens the manager; download a file from home (e.g. the `z.zip` from /tmp, or a file created in `~`).
14. [ ] **Persistence.** Create `echo ficou > ~/p.txt`, **Save files now**, close the tab, open again: `cat ~/p.txt` → `ficou`.
15. [ ] **External keyboard and shortcuts.** With a physical keyboard: type commands, Enter (once only, no double line), arrows ↑/↓ (history), Tab (completes), Ctrl+C (interrupts `sleep 30`), Ctrl+D (exits `cat`; `su`/`exit`). On screen without a physical keyboard: key bar (esc, tab, ctrl, ^C, ^D, arrows, `|`, `~`, `/`, `-`); `ctrl` + letter sends Ctrl+letter.
16. [ ] **Rotation and virtual keyboard.** Rotate the iPad/iPhone: the terminal readjusts columns and rows (run `stty size` before and after, the value changes). Open the virtual keyboard: the key bar stays above it and the prompt stays visible.
17. [ ] **External screen (iPad only).** Mirror/extend to the external screen and open the terminal there: the terminal fills the window, `stty size` matches the visible size, the text is readable and typing (physical keyboard) works.

## What to write down if it fails

- The **exact command** typed (or the button tapped) and the message that appeared.
- The **time** (how long you waited before giving up, or how long it took).
- A **screenshot** of the whole screen.
- Device (iPad A16 / XeOS or iPhone) and whether the network was `wisp`, `No network` or airplane mode.

## Results table

| Step | ok/failed | Time | Note |
|---|---|---|---|
| 1 Open from the Hub | | | |
| 2 Cold / warm boot | | | |
| 3 Offline (airplane + reload) | | | |
| 4 uname -a | | | |
| 5 ls / | | | |
| 6 Pipe and redirect | | | |
| 7 help and bench | | | |
| 8 Store (% / speed / ETA) | | | |
| 9 python3 | | | |
| 10 sqlite3 / jq / rg | | | |
| 11 zip / unzip | | | |
| 12 /mnt: list, dd skip=, sha256sum, write back | | | |
| 13 Files / Import | | | |
| 14 Persistence | | | |
| 15 External keyboard and shortcuts | | | |
| 16 Rotation and virtual keyboard | | | |
| 17 External screen | | | |
