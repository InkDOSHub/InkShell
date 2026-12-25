# 7-Zip 25.01 `7zzs` (test input only)

`7zzs` is the unmodified static x86-64 Linux binary from the official 7-Zip 25.01 release,
`7z2501-linux-x64.tar.xz` (https://github.com/ip7z/7zip/releases/tag/25.01, also https://www.7-zip.org/).

- SHA-256 of `7zzs`: `5ef56fbef44a9b618036a90039d4a709a18e0950d7939112114f5c43674c5422`
- SHA-256 of `7z2501-linux-x64.tar.xz`: `4ca3b7c6f2f67866b92622818b58233dc70367be2f36b498eb0bdeaaa44b53f4`
- Source code: https://github.com/ip7z/7zip (tag 25.01) and https://www.7-zip.org/download.html (`7z2501-src.tar.xz`).
- License: see `License.txt` (copied from the release). Most of the code is GNU LGPL 2.1+; some code is LGPL with the
  unRAR license restriction (the RAR decoder may not be used to re-create the RAR compression algorithm); some is BSD 2/3-clause.
  Copyright (C) 1999-2025 Igor Pavlov.

It is a test program for the x86-64 front end (`../../7zip.html`, `../../tests/7zip-node.mjs`). It lives only on this
test branch and is never served from `main`. The emulator code itself (MIT) contains no 7-Zip code.
