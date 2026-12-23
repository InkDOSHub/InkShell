# FULL-CHECK: before another engine becomes the default

One workflow, `.github/workflows/fullcheck.yml`, started by hand. It runs the tests that exist, on both browsers, once per engine **on the same machine**, and lists what differs. At most 8 jobs at once. Only 00h-07h São Paulo (`docs/MANAGERS.md`, CI budget).

```
gh workflow run fullcheck.yml -f queries='jit2=0 jit2=1' -f soak_minutes=45     # everything
gh workflow run fullcheck.yml -f groups='snap offline1'                          # some groups, or single tests
```

## Pieces
| File | What it does |
|---|---|
| `tests/page-q.mjs` | Preloaded into any browser test. Adds `PAGE_QUERY` to the page's address and proves which kernel ran: `uname -v` in the guest against the build id inside the `.wasm` file. No proof, or the wrong kernel = exit code 1. The test itself is not changed. |
| `tests/fullcheck.mjs` | Runs tests once per query, engines interleaved, and prints: result and seconds, the engine seen, checks that differ, times next to each other. `BROWSER=chromium QUERIES='jit2=0 jit2=1' node tests/fullcheck.mjs term-open` works locally too. |
| `realbench-ci.yml` | Inputs `queries`, `reps`, `browsers`: the same comparison for realbench alone. Without inputs it runs as before. |

A query is one engine: `jit2=0`, `jit2=1`, `jit2=1&kwemu=seats=12`, or `default` (what the page takes by itself). The first one is the reference.

## Groups
| Group | Jobs | What |
|---|---|---|
| `soak` | 4 (browser x engine) | `tests/soak.mjs`, `soak_minutes` each |
| `node` | 1 | 28 tests of the catalog programs, same guest under Node; the engine is changed by putting the other `.wasm` in the npm package |
| `cts` | 1, Chromium | Vulkan CTS, the `pipeline` shard |
| `base`, `disk`, `term`, `prog`, `net`, `gfx` | 2 each | boot, memory, files, swap, terminal, C, macOS commands, network, windows |
| `snap` | 2 | saved sessions |
| `compat-score`, `realbench-ci` | 2 each | commands; the owner's benchmark, 3 rounds |
| `native-arm` | 1 | the same benchmark without InkShell on an arm64 runner, 3 rounds; runs with `realbench-ci`. The iPad's numbers are never divided by an x86 number |

## How to read the result
- A check listed under "checks that differ" and red only with the new engine is a **regression to explain**. `unstable` = the same engine gave both results.
- A test red with both engines says nothing about the new engine. Many tests ran only in WebKit until now; in Chromium they may be red for their own reasons.
- Times: only the comparison inside one job, median of 3 rounds. Runners are not the iPhone.

## Not covered: run separately or missing
- **Saved sessions:** `?jit2=1` has them since JIT2-SESSION; before it the `snap` group differs.
- **A way back:** there is no `?jit2=0` and no switch in Settings yet.
- **Upgrade from old saved data** (`bf1-upgrade`): own workflow, not in the groups.
- **Also outside the groups:** boot4g, r1-relay (live relays), d2-dl, m7-hub, inktools, game-sound, perf-game, vk-callcost, and the full Vulkan CTS (only the `pipeline` shard is in).
- **Own workflows that already compare engines or run by themselves:** raw-set, jit-fuzz.
- **Only on a device:** real iPhone/iPad memory limits, heat, touch, a page put in the background.

## State
A new workflow can be started by hand only after it is on `main`; its `pull_request` trigger runs `help-man` in both browsers. The whole check has not run yet. `mem-ceiling` in Chromium failed with both engines at 320 MB; its limit is now 1024 and has not been run again.
