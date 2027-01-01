# X86-LSE2 page tests (WebKit first; machine gate before each browser run)

Scripts (copied from the agent scratchpad; `r3.sh`, `ab.sh`, `gate.sh` hold scratchpad paths in `F=`/`L=`: edit them).
- `la-x.mjs` (needs `lib/page.mjs`, playwright, `ws`): boots the page with a local Alpine mirror + Wisp relay.
  `PHASE=x`: cpuinfo, `ua.c` probe (unaligned LDAR/LDAPR/STLR/LDXR/CASAL/LDADDAL), `st.c` stress (2 and 4 threads,
  unaligned CASAL/LDADDAL/LDADDALB counters in one 16-byte granule, prints EXACT/WRONG), Wine edge 11.21 + FEX PPA DLLs
  (xtajit.dll = libwow64fex.dll, amd64 key -> libarm64ecfex.dll), then `HV` runs (`name=exe=ENV;...`, default hello64 x2,
  hello32, TSO on). `CPUS=2` sets 2 CPUs (localStorage uk-machine). `ISA=-uscat,-lrcpc` adds kw.isa to the command line.
  `PHASE=b`: A/B bench (BusyBox sh loop, GNU gzip -6 x3, python3, 7zz a -mx=3), ms from /proc/uptime.
- Files served at http://mirror.test/files/ (not committed, binaries): `ua.b64`/`st.b64` (base64 of ua.c/st.c),
  `fexl.tgz` (hello32.exe, hello64.exe from tests/x86-wine-fex/hello.c, mingw), `ec.tgz` (FEX PPA 2612
  libwow64fex.dll + libarm64ecfex.dll), `trim.txt` (now `winefex/trim.txt`: 436 Wine files removed to fit the 2 GB root). Built as in PR #1081.
- Example: `TREE=<checkout> PH=x ./r3.sh W wk-x.log`; `CPUS=2 ... PH=x`; `REPS=1 ./ab.sh 6 ab.txt` (A = main, B = head).

Results (`results/`, WebKit, ?data=0&mem=4096):
- wk-x1/x2 (bundle 7b24a5c, 1 CPU): Features list lrcpc, uscat; ua.c all ok (main: 9 SIGBUS, wk-x4); stress EXACT;
  hello64 TSO on: "Unhandled page fault on read access to 21FDBC" (an 8-byte access crossing 16 bytes: faults on
  real LSE2 too; Wine needs an ESR record to raise DATATYPE_MISALIGNMENT, which FEX then handles).
- wk-x4 (main) and wk-x5 (head, kw.isa=-uscat,-lrcpc): the same page fault.
- wk-x6 (bundle cbbdb15 = + ESR kernel patch, 1 CPU): hello64 TSO on prints (loop_ms 550, 510), hello32 TSO on prints
  (479), hello64 TSO=0 518. Stress EXACT.
- wk-x7 (cbbdb15, 2 CPUs): stopped at ua.c: "unresolved kernel import env.__lshrti3" (u128 shift in the SMP granule
  path). Fixed in fe08a060 (byte loop; build.sh now refuses a bundle with compiler-rt *ti3 helpers). Not yet re-run.
- JIT-BUILD run 53008219704 (fe08a060) stopped at that guard, but on `__multi3`, not an import: a function the kernel
  defines, listed in the main module's name section of every bundle (also the 10-patch d9cc8f8b). [container] the SMP
  kwemu (`zig build -Dkwemu-jit=true -Dkwemu-atomics=true`) of fe08a060's 0011 has no *ti3 name; de5d90de's has
  `__lshrti3` and `__ashlti3`. The guard now matches only import entries (`env` + name): cbbdb15 is refused, d9cc8f8b passes.
- ab1 rounds 1-6 (main vs bundle 7b24a5c, 1 CPU), medians head/main: shloop 1.05, gzip 0.88, python 0.92, 7z 0.88
  (ranges overlap widely: noise; no slowdown beyond noise). Round 7 incomplete (gate). ab2: 1 partial round.
