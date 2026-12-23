# CI tests: what each one is for, and what to do with it

Item CI-TIDY, phase 1: **the list only**. No test or workflow was changed. Everything below is a proposal. Two parts that remove nothing are already PRs: the network wait (#888) and the night round (#889). Joins, moves to the night and archiving wait for the owner.
Data: 2026-12-23, the 132 workflows on `main`, the runs since 2026-12-14, and one full round (PR #886, 68 workflows).

## 1. Result

Less is better in every column.

| What changes | Now: minutes / jobs | After: minutes / jobs |
|---|---|---|
| PR #886, measured round | 212.6 / 105 | about 128 / 56 |
| Middle PR of 49 recent ones | 115 / 58 | about 85 / 40 |
| Average of the same 49 | 96 / 46 | about 68 / 31 |
| Only `app.js` | 50 / 27 | about 36 / 18 |
| Version numbers only (`app.js`, `index.html`, `unkernel.js`, `sw.js`) | 133 / 60 | about 91 / 41, or about 6 with section 5 |
| `wasi.js` | 58 / 31 | about 24 / 11 |

"Now" for #886 is measured. The other "now" rows apply each workflow's `paths:` to the PR's file list and add the minutes of its newest green run. "After" is an **estimate**: test times are measured, but the joined jobs do not exist yet. Minutes are machine time, not waiting time.

| Proposal | Workflows |
|---|---|
| KEEP on each change (7 of them smaller) | 66 |
| JOIN with others | 40: 39 become 5 jobs, and `inktools-big` goes into `inktools` |
| NIGHTLY, or before a release | 8 (4 already run only there or by hand) |
| ARCHIVE | 18 |

Of the 85 minutes saved on #886, about 20 move to the night round and 9 to the check before a release; they do not disappear.

## 2. The biggest gain needs no test removed

Seven workflows spend most of their time waiting for a network that the test does not have.

- In the Node tests the guest has no network. The first `grep`, `sort` or `gzip` makes the guest install four fast programs (`gzip grep sort hashtools`). Those missing from the test's local folder are fetched from the internet, and the fetch fails slowly: about 81 s for one, about 161 s for two or more. In `close-lazy` and `open-read`, `apk add` also waits 60 s per retry.
- Cost in #886: **about 30 of 213 minutes**.
- Fix: `tests/m3-prep.sh` always puts those four files in the local folder. `close-lazy` and `open-read` also set `INKSOC_RETRY_WAIT=0 INKSOC_LIMIT_WAIT=0`.

Tried on a local copy, every check still OK:

| Test | CI now | Local, with the fix |
|---|---|---|
| open-read | 558 s | 58 s |
| close-lazy | 489 s | 73 s |
| py-edit | 177 s | 20 s |
| as2-gawk | 174 s | 14 s |
| as3b-yq | 170 s | 10 s |
| sh-wasm, 3 steps | 272 s | 37 s |
| as6b-graphviz | 172 s | 13 s |

The CI and local machines differ. Without the fix, as3b-yq took 162 s locally too, so the wait is the cause and not the machine.

**In CI (PR #888):** the seven, plus `m3-catalog` without its cache step, went from 36.8 to 7.5 machine minutes in one run each. Same number of OK lines in seven of the eight; `as2-gawk` has two checks more.

**On the page** the wait is rare, but the measurement found a bug: with the network gone and `grep` never used before, the first `grep` is answered by BusyBox and the next ones fail (rc 127). Numbers: comment "OFFLINE-GREP" on #694.

## 3. A check that never runs

`as2-gawk` said it compared the catalog's gawk with Alpine's own. In CI Alpine's gawk could not be installed (no network), so the log said "0 same, 0 differ" and the test was green. PR #888 supplies the package and makes a missing comparison a FAIL. First real result: 12 the same, 1 different (the `--version` text).

## 4. The ten largest gains, measured on #886

| | Change | Minutes saved | Coverage lost on each change |
|---|---|---|---|
| 1 | The network wait (section 2) | 29.8 | None |
| 2 | start-parts: start time in 1 of 4 cases (WebKit, 100 ms) | 9.4 | Slower start only in Chromium, or only with no delay |
| 3 | ram-big: 1 of 4 devices | 7.6 | Memory growth on the other three, until the next morning |
| 4 | modules-twice: archive | 7.3 | The size of a second copy; offline1 still catches the copy |
| 5 | wasi-freeze: do not repeat it on main's code | 4.7 | None |
| 6 | s3-swap: 1 of 3 RAM sizes | 4.0 | The other two sizes, until the next morning |
| 7 | realbench-ci: only at night | 3.5 | Benchmark, until the next morning |
| 8 | 15 guest program tests in 1 job | 2.5, and 14 jobs | None |
| 9 | 4 relay tests in 1 job | 2.4, and 3 jobs | None |
| 10 | net2: at night | 2.3 | A fault only the real relay shows, until the next morning |

Next: s4-giveback 2.1, st1 2.1, xeos-mem2 2.0 (4 jobs in 1), s1-swap 1.8, guest-bridge 1.6 and 7 jobs, page-small 1.5, js-jit 0.5.
Joining saves few minutes once the wait is gone. Its gain is jobs: runners are what a change waits for.

## 5. Narrower `paths:`

- **Version numbers.** 10 of the last 29 merges that touched the page files changed only numbers in them, and each started every page test. `paths:` cannot see inside a file. Proposal: keep the numbers in one small file, tested by `test` alone. A wrong number can still serve an old file, so the `?v=` check in `test` stays.
- **A workflow's own file.** #886 edited 36 workflow files. 23 workflows (63 min) ran only for that. It is right to run a test whose workflow changed, but a mechanical edit of many could run a sample. Over 49 PRs this is only 6% of the minutes, so it is not urgent.
- **`docs/DEVICE-CHECK.md`** starts `jittail-ios` (3.8 min). Remove it from the list.
- **`overlay.tar`** starts `s1-swap`. Swap depends on the kernel; the kernel files are enough.
- Other docs already start nothing.

### After app 531 (#886): 35 workflows no longer run again on `main`

The list already uses the workflow files of #886, now on `main`. The minutes in section 1 are per change, so the saved second run after each merge is extra.

- **`m3-catalog`: remove its cache step.** Nothing on `main` fills the cache now, so new branches will miss it. That costs almost nothing: in 24 green runs the download step took 0-1 s with the cache (23 runs) and 3 s without it (1 run). The whole job takes 37-55 s with the cache and took 52 s without it. No other workflow uses this cache.
- **`graph`: keep it, by hand only.** Its step for `main` still works when started by hand on `main`, so keep the step. No run on `main` since 12-14 was found, so the trigger change lost nothing in practice. The real problem is older: `docs/graph/SUMMARY.md` is from 12-14, 51 commits ago, and agents are told to read it first. Proposal: the manager starts it before each release and merges the branch it makes.
- **What is lost:** two PRs that are green alone can break together, and these 35 tests no longer see `main` after the merge. The night round runs on `main` and can catch that, so it is extended first: PR #889 runs 39 workflows there (section 7).

## 6. Shared setup

| Joined job | Tests | Estimate |
|---|---|---|
| guest-programs | as1-ashell, as2-gawk, as3a-tools, as3b-yq, as3c-fq, as3d-sg, as4-xml, as6b-graphviz, ls-lr, py-edit, py-proc, bash-wasm, m3-catalog, find-root, stale-refresh | 4.5 min |
| guest-bridge | call-trim, call-less, close-lazy, open-read, dup-here, wake-message, sub-self, sh-wasm | 6.7 min |
| host-tools | apk-opts, mac-small, keep-file, tar-gz, ping-args, wget-keep, bench-stop, cat-upgrade | 1.5 min |
| relay-local | apkresume, netresume, net-drop, relay-order | 8.0 min |
| page-small | echo-nl, storage-denied, mac-cmds3, and one small `dl` check from d2-dl (its time is not in this number) | 2.8 min |

Rules for a join: each test stays its own step, runs even when an earlier one fails, and keeps its name and time limit, so a red still says which test. A joined job starts when any of its tests would have started, so a small change can run more tests than today; the estimates above already count the whole job.

## 7. Risks

1. **The night round is new.** PR #889 adds one for 39 workflows: those that left `main`, and the NIGHTLY rows below that no round had. It must be merged, and have run a full night, *before* any test leaves the changes, and someone must read the result each morning.
2. **The full check before a release has never run whole**, says `docs/FULLCHECK.md`. "Fullcheck has it" below means the test is on its list, not that it has passed there. Not on the list: bf1-upgrade, boot4g, jittail-ios, net-drop, relay-order, app-parts, start-parts, wasi-freeze, wasm-many.
3. **bf1-upgrade protects user data**, so it stays on each change (manager's decision, 6.8 min).
4. **ARCHIVE saves little time**: about 4% of the minutes of the 49 PRs, a fifth of that from `modules-twice`. The others start mostly when their own files change. The manager must confirm that each one's decision is taken. One is more than a measurement: `game-sound` is the only test that a game's sound reaches the page, and Fullcheck does not have it. It is archived only after a short check of that exists.
5. **Few reds were checked one by one.** "Not checked" means exactly that.

## 8. The standing rule (proposal)

1. A new test says in its first line what it protects, and joins an existing file or job when it can. A new workflow needs a reason in the PR.
2. A measurement leaves the per-change round in the PR that closes its item.
3. The manager checks both at each merge, and adds or changes the row in this file.
4. Before each release, and at least once a month, the manager reviews this list: slowest ten, tests with no real catch, reds that were the test's fault. The owner sees what is to be removed first.
5. Before each release the manager starts `graph` by hand on `main` and merges the branch it makes, so the code map is current.
6. A test that protects user data (disk, `/mnt`, upgrade) is never archived for being green.

## 9. The list

How to read it:

- **Min / jobs**: #886 when it ran there, else the newest green run. Install time included.
- **Runs on**: "change" = by `paths:` on a PR or a `claude/` branch; then how many of the 49 PRs would start it.
- **Other test**: (R) = both tests were read; "checks only" = only their checks were read; (H) = only the headers were compared, so read both before phase 2 acts on it.
- **Red runs**: REAL = confirmed in the fixing change. "Probably" = concluded from logs and dates. "Not checked" = not read.
- In the last column "-" = nothing changes.

### KEEP on each change (66)

Includes the tools that are not tests (builders, publishers, summaries).

| Workflow | What it protects | Other test for the same thing | Min / jobs | Runs on, PRs of 49 | Red runs since 12-14: product defect? | Proposal | What would escape, and who catches it |
|---|---|---|---|---|---|---|---|
| app-parts | Parts of `app.js` that no other test names, with a stand-in engine | page-unkernel covers the real engine, not these parts (H) | 4.4 / 2 | change, 29 | 2 red: not checked | **KEEP** | - |
| bf1-upgrade | A very old page (engine 0.2.0), then this one, in the same profile: `/data` kept | data-opfs "migrate" covers the move of `/data` to faster storage, not an old page or engine (checks only) | 6.8 / 2 | change, 30 | 10 red: most are the browser install; the rest not checked | **KEEP** | - |
| boot4g | The start does not wait for a slow network; a reload downloads nothing; UPDATE brings the new copy | offline1 also counts repeated downloads, on a second start (R, checks only) | 2.1 / 1 | change, 29 | 8 red: 4 are files fetched again on a plain reload, probably real (cause not confirmed) | **KEEP** | - |
| catup-page | The old-stub hang seen on a phone, on the real page | cat-upgrade (R) | 2.0 / 2 | change, 26 | 5 red: browser install | **KEEP** | - |
| cc | C compiles and runs on the page | compat-score runs many commands, clang not checked (H) | 1.1 / 1 | change, 4 | 5 red: 4 browser install, 1 not checked | **KEEP** | - |
| ci-summary | Not a test: short summary per run | None | 0.1 / 1 | after runs, 0 | No red since 12-14 | **KEEP** | - |
| compat-score | Everyday commands on the page, and what a first-time user sees | nightly already runs it (R) | 7.2 / 2 | change, 5 | 10 red, mostly while the score was being built | **KEEP** | - |
| data-opfs | The saved disk: 1 GB in `~`, small disk, move from the old storage, move cut in the middle | disk-safe: damaged headers, not the move (H) | 10.5 / 5 | change, 26 | 22 red: most are the browser install; the move reds are around #861, not checked one by one | **KEEP** | - |
| dev-check | `inkcheck`, reload, `inkcheck --after`: files survive | stab-session: reload and killed tab, measurement (R) | 1.7 / 1 | change, 14 | 1 red: browser install | **KEEP** | - |
| disk-safe | Damaged, missing or unfinished disk headers never lose data | disk-wk: attach errors (H) | 9.0 / 2 | change, 27 | 3 red: 2 on one message, not checked | **KEEP** | - |
| disk-wk | The disk attaches after reloads | disk-safe (H) | 3.6 / 2 | change, 3 | 2 red: one reproduced a real problem of a user's phone (REAL) | **KEEP** | - |
| disp-wl | The guest's windows over the terminal, frames as Vulkan images | vk-on has Vulkan without windows (H) | 5.4 / 4 | change, 26 | No red since 12-14 | **KEEP** | - |
| door-mirror | With no service worker, the second start reads the saved copy | offline1 is the same promise with a service worker (R, checks only) | 3.2 / 2 | change, 1 | No red since 12-14 | **KEEP** | - |
| exec-self | A program that starts itself under another name (coding agent on the page) | bash-wasm has part of it (H) | 5.7 / 2 | change, 1 | 1 red: not checked | **KEEP** | - |
| fullcheck | Not a test: the full round by hand before a release | Contains 40+ of the page tests (R) | 3.4 / 5 | change, 3 | Not counted | **KEEP** | - |
| gfxtest | The graphics self-test page opens and runs | vk-on (H) | 2.9 / 1 | change, 5 | No red since 12-14 | **KEEP** | - |
| graph | Not a test: writes the code map | None | 0.5 / 1 | change, 1 | No red since 12-14 | **KEEP**, by hand before each release | - |
| help-man | `help` and `man`, offline | None (H) | 4.1 / 1 | change, 1 | No red since 12-14 | **KEEP** | - |
| idle-net0 | A program started after 20 s idle does not hang (no network) | xeos-mem2 found it, does not test it (H) | 6.0 / 4 | change, 1 | No red since 12-14 | **KEEP** | - |
| inktools | InkTools (PDF, images, zip) without Linux | inktools-big (H) | 1.0 / 1 | change, 2 | No red since 12-14 | **KEEP** | - |
| jit-build | Not a test: builds the engine; checks that the base build gives the same bytes | None | 72.2 / 2 | own branch, 0 | No red since 12-14 | **KEEP** | - |
| jit-latent | Three rules of the engine's unit tests | jit-fuzz (H) | 2.3 / 1 | change, 0 | No red since 12-14 | **KEEP** | - |
| jit2-check | The older JIT (the way back) still works | Same test as page-unkernel, other engine (H) | 3.0 / 1 | own branch, 0 | 1 red: not checked | **KEEP** | #883 deletes this workflow with the old engine |
| jittail-ios | After the browser kills the page, the next load starts | st1 and lab simulate a cut test, not a cut start (H) | 3.8 / 2 | change, 29 | 3 red: 2 browser install | **KEEP** | - |
| js-jit | The two JavaScript programs give the same answers, in the guest and on the page | None | 3.1 / 3 | change, 10 | 1 red: not checked | **KEEP** (smaller: 2.6 min) | - |
| lab | The lab page: full run, killed tab, hanging test | None | 18.7 / 4 | change, 4 | 8 red: the "each" job, a benchmark step; not checked | **KEEP** | - |
| m14-files | Upload, download, `/mnt` write on the page | m4-fs: the same file system code in Node (H) | 1.9 / 1 | change, 30 | 29 red: ~20 are the same WebKit storage error in one read-only check, probably not the product | **KEEP** | - |
| m19-nonblocking-pipe | Pipes between WebAssembly programs do not hang | wasm-many: many programs, no pipes (H) | 1.8 / 1 | change, 14 | 6 red: mostly browser install | **KEEP** | - |
| m4-fs | `/mnt` file system in Node: big files, holes, writes | m14-files on the page (H) | 0.5 / 1 | change, 5 | 1 red: old bytes in an emptied file, fixed by #851 (REAL) | **KEEP** | - |
| m7-hub | The Hub's `python3 -c` lines run in the guest | None (H) | 2.8 / 1 | change, 1 | No red since 12-14 | **KEEP** | - |
| mac-cmds | say, caffeinate, ssh | None | 1.5 / 1 | change, 2 | 2 red, while being built | **KEEP** | - |
| mac-cmds2 | More macOS commands | None | 1.4 / 1 | change, 1 | 1 red, while being built | **KEEP** | - |
| mem-reload | Memory after 5 reloads; synced writes are kept | dev-check: one reload (H) | 11.1 / 2 | change, 4 | 3 red: the job without the fix, on purpose | **KEEP** | - |
| mnt-remember | A chosen folder is mounted again after a reload | m14-files does not reload (H) | 1.6 / 2 | change, 1 | 1 red: not checked | **KEEP** | - |
| nightly | Not a test: the night round | Runs compat-score, realbench-ci, vk-cts-full, raw-set (R) | 69.1 / 17 | change, 2 | 2 red: not checked | **KEEP** | - |
| offline1 | Second start from the saved copy; start with no network | boot4g, door-mirror (R, checks only) | 1.5 / 1 | change, 29 | 8 red: 5 are files kept twice or fetched again, probably REAL (#839, #843) | **KEEP** | - |
| openal-fast-test | The fast sound library installs and works | None | 1.2 / 1 | change, 4 | 1 red: wrapper downloaded in two places (a real catch on a branch) | **KEEP** | - |
| openal-fast | Not a test: builds the sound library | None | 1.9 / 1 | own branch, 0 | No red since 12-14 | **KEEP** | - |
| os-base | First start: shell profile, local time, a service survives a reload | test (page-unkernel) boots, does not check these (H) | 4.2 / 2 | change, 3 | 1 red: no profile on first start, probably REAL, before merge | **KEEP** | - |
| overlay-guest | The overlay scripts in a real guest | The host-tools tests: same scripts, no guest (H) | 1.5 / 1 | change, 3 | No red since 12-14 | **KEEP** | - |
| perf-game | Tool for the open game items: speed of a game | raw-set (nightly) has game scenes (H) | 10.0 / 1 | own branch, 0 | 7 red: not checked | **KEEP** | - |
| ping | ping on the page | ping-args (H) | 1.4 / 1 | change, 1 | No red since 12-14 | **KEEP** | - |
| playwright-cache | Not a test: keeps the browser packages ready | None | 1.6 / 2 | change, 1 | No red since 12-14 | **KEEP** | - |
| py-numpy | NumPy imports and computes | None | 0.4 / 1 | change, 2 | No red since 12-14 | **KEEP** | - |
| r1-relay | Our relay: tokens, refusals, page fallback | relay-fallback: same worker with stand-ins, no network (H) | 1.4 / 1 | change, 5 | 21 red: nearly all the fallback check measuring the wrong thing, fixed by #840 (test's fault) | **KEEP** | - |
| ram-big | The RAM Linux gets per device, page memory stays bounded | s3, s4: memory with swap (H) | 10.2 / 4 | change, 29 | 9 red: some browser install; the rest not checked | **KEEP** (smaller: 2.6 min) | The other three device cases at night. The amount chosen per device can be checked without the long laps |
| relay-fallback | The relay goes to the public ones when needed (stand-ins) | r1-relay (H) | 0.6 / 1 | change, 2 | No red since 12-14 | **KEEP** | - |
| s3-swap | A program sized to the storage finishes with swap | s4 (H) | 6.0 / 3 | change, 27 | 20 red: install, plus a memory limit raised later; no defect confirmed | **KEEP** (smaller: 2.0 min) | Two of the three RAM sizes only at night |
| s4-giveback | Swap gives the storage back after closing | s3 (H) | 4.2 / 2 | change, 29 | 20 red: about half install; the rest mainly the test's own limits (its comments record the fixes) | **KEEP** (smaller: 2.1 min) | The non-default storage case only at night |
| snap-snd | Saved sessions with and without the sound card | term-snap: sessions with no sound (H) | 3.6 / 2 | change, 1 | No red since 12-14 | **KEEP** | - |
| start-parts | Parts of the start; is the start slower than main? | boot4g also compares the start with main, slow network only (R, checks only) | 17.3 / 6 | change, 26 | 15 red: 13 "slower than main", most by 51-128 ms, two by 591 and 1083 ms; not checked one by one | **KEEP** (smaller: 7.9 min) | A start slower only in Chromium or only with no delay. Seen before a release, by the same test against the last release |
| term-awake | A running command keeps the screen on; the prompt does not | None | 2.6 / 2 | change, 1 | 1 red: browser install | **KEEP** | - |
| term-open | open, get, pbcopy, pbpaste | mac-cmds\*: other commands (H) | 1.2 / 1 | change, 1 | No red since 12-14 | **KEEP** | - |
| term-snap | The session survives a reload, with 500 MB in memory | snap-snd (H) | 23.2 / 13 | change, 3 | 12 red: most on one branch, the 500 MB case, while it was built | **KEEP** | - |
| test | WASI checks, catalog, the page's main test, terminal gates | The base for all others | 5.8 / 4 | change, 48 | 87 red: ~70 the workflow rule check, the rest downloads and branches in work; a missing `?v=` was a right catch | **KEEP** | - |
| tidy | Code rules on changed files | None | 0.3 / 1 | change, 45 | 3 red: all right catches or a deleted branch | **KEEP** | - |
| touch-pad | On-screen controls for windows | disp-wl shows windows, no controls (H) | 6.2 / 3 | change, 4 | No red since 12-14 | **KEEP** | - |
| type-lost | Fast typed lines are not lost | echo-nl: wrapping only (H) | 8.5 / 6 | change, 2 | 1 red: 96 of 100 lines arrived, on the branch that studied it | **KEEP** | - |
| uk-kernel | Not a test: builds the kernel | None | 37.8 / 1 | change, 0 | No red since 12-14 | **KEEP** | #883 deletes this workflow with the old engine |
| vk-icd-ab | A new graphics driver sends the same messages | vk-cts-full checks results (H) | 1.7 / 1 | change, 2 | No red since 12-14 | **KEEP** | - |
| vk-lost | The program goes on when graphics are lost | None | 0.9 / 1 | change, 4 | No red since 12-14 | **KEEP** | - |
| vk-on | Vulkan works with `?vk=1`, and nothing changes without it | disp-wl (H) | 2.3 / 2 | change, 26 | No red since 12-14 | **KEEP** | - |
| wasi-freeze | Programs survive a page blocked for over 30 s | None | 10.8 / 2 | change, 12 | 1 red: both programs dead, on its own branch before the fix | **KEEP** (smaller: 6.1 min) | Nothing: only the second run, on main's code, is dropped; it does not decide the result |
| wasm-many | Hundreds of short programs in a row | None | 4.3 / 2 | change, 9 | 1 red: out of memory after 294 of 300, not checked | **KEEP** | - |
| wasm-tools | Not a test: builds the catalog | None | 1.6 / 2 | change, 1 | No red since 12-14 | **KEEP** | - |
| xeos-mem2 | Memory pressure signals are used; without them nothing changes | None | 3.9 / 4 | change, 29 | 12 red: 8 install, 2 "sort" did not run, 2 while it was changed | **KEEP** (smaller: 1.9 min) | Nothing: 4 jobs become 1 |

### JOIN (40)

| Workflow | What it protects | Other test for the same thing | Min / jobs | Runs on, PRs of 49 | Red runs since 12-14: product defect? | Proposal | What would escape, and who catches it |
|---|---|---|---|---|---|---|---|
| apk-opts | The `apk` wrapper's options for catalog names, and Ctrl+C | overlay-guest runs the same script in a real guest (H) | 0.2 / 1 | change, 3 | No red since 12-14 | **JOIN** with host-tools | Nothing: same checks, one job |
| apkresume | After the relay refuses connections (limit), the page opens a new session by itself | netresume: same harness, other relay rule (R); net-drop also tests a refusing relay (H) | 3.3 / 1 | change, 26 | 3 red: not checked one by one | **JOIN** with relay-local | Nothing: same checks, one job |
| as1-ashell | 15 BSD tools of the catalog start and answer in the guest | Other as\* tests: same setup, other programs (H) | 0.3 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| as2-gawk | The catalog's gawk: features, pipes, files | as3b (R): same setup, other program | 3.0 / 1 | change, 10 | No red. Its side-by-side with Alpine's gawk never runs in CI (section 3) | **JOIN** with guest-programs | Nothing |
| as3a-tools | bat, sd, numbat, age, minisign, json2csv answer in the guest | as\* (H): same setup | 0.4 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| as3b-yq | yq reads, converts and edits a file in place | as2 (R): same setup | 3.0 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| as3c-fq | fq answers in the guest | as\* (H): same setup | 0.5 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| as3d-sg | sg and betterleaks answer in the guest | as\* (H): same setup | 0.7 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| as4-xml | xmllint, xmlcatalog, xsltproc answer in the guest | as\* (H): same setup | 0.5 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| as6b-graphviz | dot, the layouts and the graph tools answer in the guest | as\* (H): same setup | 3.2 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| bash-wasm | The WebAssembly bash: features with known outputs, fork emulation | sh-wasm does this for dash, not bash (H) | 0.4 / 1 | change, 10 | 1 red, while exec-self was being built | **JOIN** with guest-programs | Nothing |
| bench-stop | Ctrl+C stops bench, xbench, realbench, memtest; a failed program is not a fast one | overlay-guest checks bench/xbench/memtest in a guest (H) | 0.6 / 1 | change, 2 | No red since 12-14 | **JOIN** with host-tools | Nothing |
| call-less | A pipe's close needs no answer: same output, fewer calls | call-trim, dup-here, close-lazy: other calls, same setup (H; close-lazy R) | 1.2 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-bridge | Nothing |
| call-trim | Fewer calls at a program's start: same output | As above (H) | 0.5 / 1 | change, 9 | No red since 12-14 | **JOIN** with guest-bridge | Nothing |
| cat-upgrade | Host unit of the catalog update: old stub runs, `apk add`/`upgrade` move to the new build | catup-page: the old stub on the real page (R). Not the same: this one has 15 cases with no browser | 0.2 / 1 | change, 26 | No red since 12-14 | **JOIN** with host-tools | Nothing |
| close-lazy | Late closes: same output, no "too many files", space comes back | open-read: other call, same setup (R) | 8.4 / 1 | change, 9 | No red since 12-14 | **JOIN** with guest-bridge | Nothing |
| d2-dl | The `dl` command works; it also measures its speed | None: the only test of `dl` (found by searching all tests) | 2.2 / 1 | change, 4 | 1 red: browser install | **JOIN** with page-small, as one small pass/fail `dl` check | The speed number. Kept: same bytes, the refusal of other sites, the usage text |
| dup-here | dup/dup2 answered in the host: same output, fewer calls | call-less (H) | 0.9 / 1 | change, 9 | No red since 12-14 | **JOIN** with guest-bridge | Nothing |
| echo-nl | Long typed lines wrap correctly | None (H) | 2.0 / 1 | change, 29 | 6 red: all browser install | **JOIN** with page-small | Nothing |
| find-root | `find / -xdev` works; ls/du/grep on `/` | ls-lr: ls and cp only (H) | 0.5 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| inktools-big | InkTools with big files stays small in memory | inktools: small files (H) | 2.2 / 1 | change, 2 | No red since 12-14 | **JOIN** with inktools | Nothing |
| keep-file | plutil, textutil, sips never lose the user's file | overlay-guest has plutil/textutil in a guest (H) | 0.2 / 1 | change, 0 | No red since 12-14 | **JOIN** with host-tools | Nothing |
| ls-lr | `ls -lR` and `cp -r` keep file identity | find-root (H) | 0.3 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| m3-catalog | python3, grep, sed, jq, make, clang, git, vim, less in the guest | sh-wasm, py-edit overlap in part (H) | 0.7 / 1 | change, 12 | No red since 12-14 | **JOIN** with guest-programs, without its cache step | Nothing |
| mac-cmds3 | osascript, screencapture, qlmanage... on the page | mac-small: osascript with no page (H) | 1.2 / 1 | change, 29 | 1 red, while being built | **JOIN** with page-small | Nothing |
| mac-small | osascript, caffeinate, `shasum -c`, tar with no browser | mac-cmds3 (H) | 0.2 / 1 | change, 2 | No red since 12-14 | **JOIN** with host-tools | Nothing |
| net-drop | The network comes back after refused or silent relays | relay-order, apkresume: other relay faults (H) | 3.1 / 1 | change, 26 | 1 red: browser install | **JOIN** with relay-local | Nothing |
| netresume | `wget` continues after the relay drops | apkresume (R); wget-keep: the script alone (H) | 1.8 / 1 | change, 6 | 2 red: browser install | **JOIN** with relay-local | Nothing |
| open-read | One call opens and reads a small file: same output | close-lazy (R) | 9.5 / 1 | change, 9 | No red since 12-14 | **JOIN** with guest-bridge | Nothing |
| ping-args | ping's options, with no browser | ping: on the page (H) | 0.4 / 1 | change, 0 | 1 red: not checked | **JOIN** with host-tools | Nothing |
| py-edit | python3: xz files, arrows and Tab | py-proc: processes (H) | 3.2 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| py-proc | python3 starts programs, with pipes, timeouts, errors | py-edit (H) | 0.5 / 1 | change, 9 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| relay-order | Our relay late or dead: who carries the traffic | net-drop (H) | 2.2 / 1 | change, 27 | 4 red: mostly browser install | **JOIN** with relay-local | Nothing |
| sh-wasm | dash against BusyBox sh; default tools; sub-shells | bash-wasm (H) | 6.0 / 1 | change, 11 | 2 red: in development | **JOIN** with guest-bridge | Nothing |
| stale-refresh | Old installed programs refresh at start | cat-upgrade: the script alone (H) | 0.4 / 1 | change, 4 | No red since 12-14 | **JOIN** with guest-programs | Nothing |
| storage-denied | Blocked browser storage does not stop the start | None (H) | 1.1 / 1 | change, 26 | 1 red: browser install | **JOIN** with page-small | Nothing |
| sub-self | A dash sub-shell runs its own file | sh-wasm's dash-sub: outputs only (H) | 0.5 / 1 | change, 9 | No red since 12-14 | **JOIN** with guest-bridge | Nothing |
| tar-gz | `tar` uses the fast gzip | open-read has a tar round trip (R) | 0.3 / 1 | change, 2 | 1 red, while being built | **JOIN** with host-tools | Nothing |
| wake-message | No wake-up is lost between page and program | m19 covers pipes on the page (H) | 0.5 / 1 | change, 10 | No red since 12-14 | **JOIN** with guest-bridge | Nothing |
| wget-keep | `wget` continues a cut download, never an older file | netresume: the same on the page (H) | 0.2 / 1 | change, 0 | No red since 12-14 | **JOIN** with host-tools | Nothing |

### NIGHTLY, or before a release (8)

| Workflow | What it protects | Other test for the same thing | Min / jobs | Runs on, PRs of 49 | Red runs since 12-14: product defect? | Proposal | What would escape, and who catches it |
|---|---|---|---|---|---|---|---|
| jit-fuzz | Random programs give the same result under the JIT | None: the only wide check of JIT results | 29.6 / 4 | by hand, 0 | 1 red: a mismatch, probably REAL | **NIGHTLY** | By hand today. Must run before any new engine is released |
| net2 | Measurement: one long session through the CI relay | netresume checks a cut session with a local relay (R) | 2.3 / 1 | change, 26 | 11 red: slow or unstable outside relay; no product defect found | **NIGHTLY** | A fault only the real relay shows, seen the next morning |
| raw-set | Speed against native Linux, scored | nightly already runs it (R) | 150.6 / 9 | own branch, 0 | No red since 12-14 | **NIGHTLY** | Nothing: already so |
| realbench-ci | The benchmark end to end, against native | nightly already runs it (R) | 3.5 / 2 | change, 6 | 4 red: benchmark step or install | **NIGHTLY** | A broken benchmark or a slower step, seen the next morning |
| s1-swap | A program bigger than the RAM, 5 GB virtual map, swap as a file on `/data` | s3, s4: the default swap disk, not the file or the 5 GB map (R for s4, checks only for s3) | 1.8 / 1 | change, 5 | 5 red: 3 browser install, 1 shared bad commit | **NIGHTLY** | A break of the swap file or the 5 GB map, seen the next morning. Run it at once when the kernel changes |
| soak | Long run of mixed work | Fullcheck includes it (R) | 9.8 / 1 | own branch, 0 | 3 red: not checked | **NIGHTLY** | Nothing: already by hand, before a release |
| st1 | Settings > Memory self-test runs, reports a cut | ram-big, s3 and s4 load memory too, none presses the button or reads its report (checks only) | 2.1 / 1 | change, 29 | 12 red: 7 on one branch while it was changed, 4 install, 1 shared bad commit | **NIGHTLY** | A broken settings button, seen the next morning |
| vk-cts-full | The Vulkan conformance subset | nightly already runs it (R) | 4.8 / 6 | own branch, 0 | 6 red: mostly setup of the package, 0 cases run | **NIGHTLY** | Nothing: already so |

### ARCHIVE (18)

The workflow stops starting on changes. The file stays, to run by hand, until the owner agrees to remove it.

| Workflow | What it protects | Other test for the same thing | Min / jobs | Runs on, PRs of 49 | Red runs since 12-14: product defect? | Proposal | What would escape, and who catches it |
|---|---|---|---|---|---|---|---|
| browser-gap | Measurement: how far WebKit is from native Linux | gap-map splits the same benchmark into parts (checks only) | 9.6 / 1 | change, 3 | No red since 12-14 | **ARCHIVE** | A growing gap; nightly realbench shows the total |
| call-cost | Measurement: where the time of one Linux call goes | None | 12.2 / 1 | change, 2 | 1 red: not checked | **ARCHIVE** | Nothing now: it only starts when its own files change |
| dash-subst | Measurement: `x=$(...)` under dash | sh-wasm's dash-sub checks the same feature's output (R) | 4.1 / 2 | change, 1 | No red since 12-14 | **ARCHIVE** | Nothing: the test file stays in Fullcheck |
| first-visit | Measurement of the live sites | None | 15.1 / 1 | change, 1 | No red since 12-14 | **ARCHIVE** | Nothing now: by hand |
| game-sound | Measurement: cost of sound in a game | snap-snd checks a saved session with sound, not that sound plays; openal-fast checks the library loads (checks only) | 31.2 / 3 | own branch, 0 | 1 red: not checked | **ARCHIVE**, only after one short check "a game's sound reaches the page" exists in openal-fast-test or disp-wl | **Until that check exists: sound of a game not reaching the page** |
| gap-map | Measurement: realbench in parts | browser-gap has the total, not the parts (checks only) | 6.7 / 1 | by hand, 0 | No red since 12-14 | **ARCHIVE** | Nothing now: by hand |
| jit-cost | Measurement of the JIT | jit-fuzz checks results, not speed (checks only) | 5.6 / 3 | own branch, 0 | No red since 12-14 | **ARCHIVE** | A slower JIT; nightly realbench and raw-set show it |
| mnt-ci | Measurement: why `/mnt` was empty in one test | The same test file, only its `/mnt` part; m14-files and m4-fs write and read `/mnt` with small or virtual files (checks only) | 5.7 / 2 | change, 1 | No red since 12-14 | **ARCHIVE** | Nothing: the test file stays in Fullcheck |
| modules-twice | Measurement: are the files kept twice on the device? | offline1 fails when one version is kept twice (R, checks only) | 7.3 / 1 | change, 5 | 1 red: not checked | **ARCHIVE** | The size of a second copy. offline1 still catches the copy itself |
| mon-cost | Measurement: cost of the resource bar | None | 6.4 / 1 | change, 3 | No red since 12-14 | **ARCHIVE** | A costlier bar; the test file stays in Fullcheck |
| openal-cost | Measurement + build of sound libraries | openal-fast tests the library in use, and does not measure it (checks only) | 8.6 / 6 | own branch, 0 | 1 red: not checked | **ARCHIVE** | Nothing |
| pkg-sweep | Measurement: many Alpine packages against native | compat-score has fewer packages and a fixed list (checks only) | 1.2 / 1 | own branch, 0 | No red since 12-14 | **ARCHIVE** | Nothing now: by hand |
| raw-native | Measurement: a game on native Linux | raw-set also runs the native side, for its own programs (checks only) | 2.7 / 1 | own branch, 0 | 1 red: not checked | **ARCHIVE** | Nothing |
| read-fast | Measurement: file, stdin and pipe reads | m19 runs pipes of 1 and 10 MB and fails on a hang or wrong output, not on speed (checks only) | 5.3 / 1 | change, 2 | No red since 12-14 | **ARCHIVE** | A slower pipe; the test file stays in Fullcheck |
| stab-session | Measurement: reloads and a killed tab | dev-check has pass/fail for reloads (R) | 1.9 / 1 | change, 1 | No red since 12-14 | **ARCHIVE** | The killed-tab case; the test file stays in Fullcheck |
| term-video | Measurement: video conversion speed | video-files tests inkvideo's own code without a browser; no other test converts a video on the page (checks only) | 4.2 / 2 | change, 4 | 1 red: not checked | **ARCHIVE** | inkvideo or ffmpeg failing on the page; the test file stays in Fullcheck |
| vk-callcost | Measurement: time per graphics call | vk-icd-ab runs the same program on two builds and also checks the results (checks only) | 1.6 / 1 | own branch, 0 | No red since 12-14 | **ARCHIVE** | Nothing: vk-icd-ab still compares |
| vk-scan-cts | Conformance with write tracking on and off | Same test file as vk-cts-full, for the memory and copy groups, with write tracking on and off (checks only) | 7.2 / 2 | own branch, 0 | 1 red: no summary, not checked | **ARCHIVE** | The mode with tracking off |
