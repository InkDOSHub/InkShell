# winefex: Wine + FEX for Windows x86 programs (item WINE-FEX-PKG)

`winefex-setup` (overlay script, `/usr/local/bin`) sets up, in one command:

1. Wine for aarch64 from Alpine edge (`apk add -X .../edge/main -X .../edge/community wine`, the mirror of this Linux's
   own repositories; LGPL, not served by InkShell).
2. `winefex-2612.1.tar.gz` from this folder with `dl site:` (the browser's network, same site), sha256 checked, unpacked at `/`:
   FEX's `libwow64fex.dll` as `xtajit.dll` (32-bit x86, WoW64) and `libarm64ecfex.dll` (64-bit x86, ARM64EC) in
   `/usr/lib/wine/aarch64-windows`; `hello32.exe`, `hello64.exe`, `trim.txt`, `LICENSE.FEX`, `LICENSE.bundled` in `/usr/local/share/winefex`.
   The download is deleted after unpacking.
3. Removes the Wine files in `trim.txt` (436 files, about 880 MB: Direct3D, OpenGL, mshtml, ...): a whole Wine does not
   fit the 2 GB disk.
4. As the user: `wineboot -i`, then `wine reg add 'HKLM\Software\Microsoft\Wow64\amd64' /ve /d libarm64ecfex.dll`.

FEX runs with its default settings (TSO on; needs the page CPU's LSE2, #1085). A second run writes nothing.
Cost (test page, container, `&data=0&mem=4096`): downloads 422 MB (Alpine) + 3 MB; 1484 MB of the disk after it (Wine 775 MB,
`~/.wine` 704 MB); needs 1700 MB free while installing (checked before `apk`); 111 s in WebKit, 93 s in Chromium.
`winefex-test` runs `hello64.exe` and `hello32.exe` and prints `hello-exe bits=N sum=2842895744 loop_ms=T run_s=S`.
`winefex-test d3d9` (item DX9-PHONE; page opened with `&wl=1`) fetches `d3d9clear.tar.gz` (48 KB, `dl site:`, sha256
checked: the Direct3D 9 sample `tests/dx9/d3d9clear.c` as `d3d9clear64.exe` / `d3d9clear32.exe` with its source), adds
`mesa-dri-gallium` (edge) when missing, sets Wine's display driver to Wayland, and runs both on Mesa llvmpipe:
`d3d9 OK bits=N ... ms_per_frame=T run_s=S`. Rebuild it: `sh winefex/d3d9-build.sh` (deterministic), then `D9SHA=` in
`overlay/usr/local/bin/winefex-test`, `sh overlay/build.sh`, and the `?v=` of `overlay.tar`.

Rebuild the archive: `EXE=DIR sh winefex/build.sh` (DIR with the two exes; without it mingw-w64 builds them), then
update `SHA=` in `overlay/usr/local/bin/winefex-setup`, `sh overlay/build.sh`, and the `?v=` of `overlay.tar`.
Licenses: THIRD_PARTY_LICENSES.md (FEX MIT, section 1; Wine from Alpine, section 2). The libraries linked into FEX's DLLs
(SoftFloat, cephes, xxHash, fmt, unordered_dense, tiny-json, rpmalloc, range-v3, LLVM runtime, mingw-w64 runtime; none GPL)
are listed with their texts in `LICENSE.bundled`.
Page test: `PHASE=w` in `tests/x86-lse2/la-x.mjs` (local Alpine mirror + relay; the DLLs come from the page's server).
Note: after `apk upgrade`, Wine's trimmed files come back (about 880 MB): run `xargs rm -f < /usr/local/share/winefex/trim.txt`.
