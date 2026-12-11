#!/bin/sh
# Builds WebAssembly (WASI preview1) command-line tools for the catalog (apk add) from upstream sources.
# usage: tools/wasm-tools/build.sh TOOL...   TOOL = ffmpeg | magick | qpdf | 7zz | sqlite3 | jq | lua | zip | unzip | rg | hashsum | coreutils | qjs | sed | find | awk | xz | tar | gzip | bzip2 | zstd | bc | file | less | grep | vim | nano | curl | git | make | python3 | python3-sci | diffutils | patch | openssl
# env: WASI_SDK (wasi-sdk-33 or later: C++ exceptions), WORK (sources, build dirs), OUT (the .wasm files)
# CI: .github/workflows/wasm-tools.yml builds them and publishes a GitHub release; the catalog points at it.
# No GPL in the engine, the page, or the worker. GPL is only a separate catalog program, source in its release (owner, 26/11): GNU grep, nano, git, diffutils 3.12, patch 2.8.1, make 4.4.1 and gawk 5.3.2 (the b_* recipes in this file; see THIRD_PARTY_LICENSES.md). Everything else: ffmpeg is built without --enable-gpl and without external libraries (LGPL-2.1+),
# 7-Zip without the unRAR code (LGPL-2.1+ and BSD-3-Clause), qpdf (Apache-2.0), ImageMagick (its own Apache-style license),
# SQLite (public domain), jq (MIT; oniguruma BSD-2-Clause inside), Lua (MIT), Info-ZIP zip/unzip (Info-ZIP license, BSD-style), ripgrep (MIT or Unlicense), hashsum (InkShell's own code, MIT), uutils coreutils (MIT), QuickJS-ng (MIT), uutils sed (MIT), uutils findutils find (MIT; oniguruma BSD-2-Clause inside), one-true-awk (MIT-style Bell Labs license), xz 5.8 (0BSD; liblzma public domain/0BSD), libarchive bsdtar (BSD-2-Clause, BSD-3-Clause; zlib license for zlib, 0BSD for liblzma), gzip (InkShell's own code on zlib, MIT), bzip2 1.0.8 (bzip2 license, BSD-style), zstd 1.5.7 (BSD-3-Clause option of its dual license), Gavin Howard's bc 7.0.3 (BSD-2-Clause; not GNU bc), file/libmagic 5.46 (BSD-2-Clause), less 692 (the BSD-2-Clause style Less License option of its dual license; the GPL-3.0 option is not used), curl (InkShell's own code, MIT).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
: "${WASI_SDK:=/opt/wasi-sdk}" "${WORK:=$PWD/wasm-tools-work}" "${OUT:=$PWD/wasm-tools-out}"
mkdir -p "$WORK" "$OUT"
J=$(nproc 2>/dev/null || echo 2)
S=$WASI_SDK/share/wasi-sysroot
T=wasm32-wasip1
export CC="$WASI_SDK/bin/clang --target=$T --sysroot=$S" CXX="$WASI_SDK/bin/clang++ --target=$T --sysroot=$S"
export AR=$WASI_SDK/bin/llvm-ar RANLIB=$WASI_SDK/bin/llvm-ranlib NM=$WASI_SDK/bin/llvm-nm STRIP=$WASI_SDK/bin/llvm-strip
P=$WORK/prefix # static libraries (zlib, libpng, libjpeg)
EMU="-D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN -D_WASI_EMULATED_GETPID"
EMUL="-lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-mman -lwasi-emulated-getpid"
EH="-fwasm-exceptions -mllvm -wasm-enable-sjlj -mllvm -wasm-use-legacy-eh=false" # C++ exceptions and setjmp/longjmp: standard wasm exception handling
SJLJ="-mllvm -wasm-enable-sjlj -mllvm -wasm-use-legacy-eh=false" # setjmp/longjmp in C (libpng, ImageMagick), link -lsetjmp
# wasi-libc links its working-directory support (__wasilibc_cwd, cwd-relative path lookup) only when the program
# references chdir/getcwd; force it so every tool resolves relative paths against the cwd that wasi.js sets
CWDL="-Wl,--undefined=chdir"
STACK="-Wl,-z,stack-size=8388608 $CWDL" # every tool's link line has $STACK

ZLIB=1.3.1 PNG=1.6.44 JPEG=3.0.4 FFMPEG=5.1.9 MAGICK=7.1.1-41 QPDF=11.9.1 SEVENZIP=24.08
SQLITE=3470200 SQLITE_YEAR=2024 JQ=1.7.1 ONIG=6.9.10 LUA=5.4.7 ZIP=3.0 UNZIP=6.0 RG=14.1.1 UUTILS=0.8.0 QJS=v0.18.0 USED=0.3.0 UFIND=0.9.1 OTAWK=2025-01-16 XZ=5.8.1 LIBARCHIVE=3.8.1 BZIP2=1.0.8 ZSTD=1.5.7 BC=7.0.3 FILE=5.46 LESS=692 GREP=3.12 GAWK=5.3.2 VIM=9.1.1400 NANO=8.3 NCURSES=6.5 GIT=2.47.1 DIFFUTILS=3.12 PATCH=2.8.1 OPENSSL=3.5.4 GMAKE=4.4.1 DASH=0.5.12
PY13=3.13.9 PY13_SHA=c4c066af19c98fb7835d473bebd7e23be84f6e9874d47db9e39a68ee5d0ce35c PYSRC_SHA=51412956d24a1ef7c97f1cb5f70e185c13e3de1f50d131c0aac6338080687afb PYWLR=python%2F3.12.0%2B20231211-040d5a6 WASIVFS=0.4.0 BINARYEN=124 WASMTIME=44.0.0 FREETYPE=2.13.3 WEBP=1.5.0 TIFF=4.7.0 PILLOW=11.3.0 PILLOW_SHA=3828ee7586cd0b2091b6209e5ad53e20d0649bbe87164a459d0676e035e8f523
PILLOW_URL=https://files.pythonhosted.org/packages/f3/0d/d0d6dea55cd152ce3d6767bb38a8fc10e33796ba4ba210cbab9354b6d238/pillow-$PILLOW.tar.gz
NUMPY=1.26.4 NUMPY_SHA=2a02aba9ed12e4ac4eb3ea9421c420301a0c6460d9830d74a9df87efa4912010 CYTHON=3.0.11 # PY-NUMPY (python3-sci)

fetch() { # github repo, tag, dir name: shallow clone once into $WORK/dir; a source tarball goes next to the binaries (LGPL)
  [ -d "$WORK/$3" ] && return 0
  echo "fetch $1 $2"
  git -c advice.detachedHead=false clone -q --depth 1 --branch "$2" "https://github.com/$1.git" "$WORK/$3"
  git -C "$WORK/$3" archive --prefix="$3-$2/" -o "$OUT/src-$3-$2.tar.gz" HEAD
}

dl() { # tarball url, dir name: download and unpack once into $WORK/dir; the tarball goes next to the binaries
  [ -d "$WORK/$2" ] && return 0
  echo "download $1"
  curl -fsSL --retry 3 -o "$OUT/src-${1##*/}" "$1"
  mkdir -p "$WORK/$2" && tar -xf "$OUT/src-${1##*/}" -C "$WORK/$2" --strip-components=1
}

compat() { # stub headers + libcompat.a for what WASI lacks (sys/wait.h, pwd.h, fork/exec/popen...)
  [ -f "$P/lib/libcompat.a" ] && return 0
  mkdir -p "$P/lib" "$P/compat"; cp -r "$here/compat/include/." "$P/compat/"
  $CC -O2 -I"$P/compat" -c "$here/compat/compat.c" -o "$WORK/compat.o" && $AR rcs "$P/lib/libcompat.a" "$WORK/compat.o"
}

zlib() {
  [ -f "$P/lib/libz.a" ] && return 0
  fetch madler/zlib v$ZLIB zlib
  (cd "$WORK/zlib" && CFLAGS=-O2 CHOST=wasm32 ./configure --static --prefix="$P" && make -j"$J" libz.a && make install)
}

libpng() {
  [ -f "$P/lib/libpng.a" ] && return 0; zlib
  fetch pnggroup/libpng v$PNG libpng
  (cd "$WORK/libpng" && CFLAGS="-O2 $SJLJ" CPPFLAGS="-I$P/include" LDFLAGS="-L$P/lib" \
    ./configure --host=$T --prefix="$P" --disable-shared --enable-static --disable-tools --disable-tests 2>&1 | tail -2 &&
    make -j"$J" libpng16.la && make install-libLTLIBRARIES install-pkgincludeHEADERS install-nodist_pkgincludeHEADERS install-pkgconfigDATA install-binSCRIPTS 2>&1 | tail -2 &&
    ln -sf libpng16.a "$P/lib/libpng.a" && ln -sf libpng16.pc "$P/lib/pkgconfig/libpng.pc")
}

libjpeg() {
  [ -f "$P/lib/libjpeg.a" ] && return 0
  fetch libjpeg-turbo/libjpeg-turbo $JPEG libjpeg
  cmake -S "$WORK/libjpeg" -B "$WORK/libjpeg/b" -G Ninja -DCMAKE_TOOLCHAIN_FILE="$WASI_SDK/share/cmake/wasi-sdk-p1.cmake" \
    -DWASI_SDK_PREFIX="$WASI_SDK" -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$P" -DCMAKE_INSTALL_LIBDIR=lib \
    -DENABLE_SHARED=OFF -DWITH_SIMD=OFF -DWITH_TURBOJPEG=OFF -DWITH_TOOLS=OFF -DWITH_TESTS=OFF -DCMAKE_C_FLAGS="$SJLJ" -DCMAKE_EXE_LINKER_FLAGS=-lsetjmp
  cmake --build "$WORK/libjpeg/b" -j"$J" && cmake --install "$WORK/libjpeg/b"
}

ffmpeg() { # 5.1: the last ffmpeg CLI that runs without threads (WASI preview1 has none). LGPL: no --enable-gpl, no external libraries (--disable-autodetect), built-in codecs only (+ zlib)
  zlib
  fetch FFmpeg/FFmpeg n$FFMPEG ffmpeg
  # WASI libc has no mkstemp/tempnam: temporary files (two-pass logs) report ENOSYS
  sed -i 's/void \*ptr= tempnam(NULL, prefix);/void *ptr = NULL; (void)prefix; return AVERROR(ENOSYS);/; s/ptr= tempnam(".", prefix);/ptr = NULL;/' "$WORK/ffmpeg/libavutil/file_open.c"
  mkdir -p "$WORK/ffmpeg/b"
  (cd "$WORK/ffmpeg/b" && ../configure --target-os=none --arch=wasm32 --enable-cross-compile \
    --cc="$CC" --cxx="$CXX" --ar="$AR" --ranlib="$RANLIB" --nm="$NM" --strip="$STRIP" \
    --extra-cflags="-O2 $EMU -I$P/include" --extra-ldflags="-L$P/lib $STACK" --extra-libs="$EMUL" \
    --disable-autodetect --enable-zlib --disable-asm --disable-inline-asm --disable-x86asm \
    --disable-pthreads --disable-w32threads --disable-os2threads --disable-network \
    --disable-indevs --disable-outdevs --disable-doc --disable-debug --disable-ffplay --enable-ffprobe \
    --disable-protocols --enable-protocol=file,pipe,data,concat,subfile,crypto,md5 &&
    make -j"$J" ffmpeg ffprobe)
  grep -q 'FFMPEG_LICENSE "LGPL' "$WORK/ffmpeg/b/config.h" || { echo "ffmpeg: not LGPL"; exit 1; }
  cp "$WORK/ffmpeg/b/ffmpeg" "$OUT/ffmpeg.wasm"; cp "$WORK/ffmpeg/b/ffprobe" "$OUT/ffprobe.wasm"
}

magick() { # ImageMagick 7, single program "magick" (convert, identify, mogrify... as links); PNG, JPEG, zlib built in
  libpng; libjpeg; compat
  fetch ImageMagick/ImageMagick $MAGICK magick
  (cd "$WORK/magick" && [ -f Makefile ] || CFLAGS="-O2 $EMU $SJLJ" CPPFLAGS="-I$P/include -I$P/compat -include compat.h" LDFLAGS="-L$P/lib $STACK" LIBS="-lcompat $EMUL -lsetjmp -lc-printscan-long-double" \
    PKG_CONFIG_LIBDIR="$P/lib/pkgconfig" PKG_CONFIG_PATH= ./configure --host=$T --prefix="$P" --disable-shared --enable-static \
    --enable-zero-configuration --disable-openmp --without-threads --disable-opencl --without-modules --disable-docs \
    --without-magick-plus-plus --without-perl --without-x --with-zlib --with-png --with-jpeg \
    --without-bzlib --without-lzma --without-zstd --without-zip --without-xml --without-fontconfig --without-freetype \
    --without-lcms --without-tiff --without-webp --without-heic --without-jxl --without-djvu --without-openexr --without-raw \
    --without-raqm --without-gvc --without-pango --without-rsvg --without-wmf --without-fftw --without-jbig --without-openjp2 \
    --without-dps --without-flif --without-lqr --without-gslib --disable-dependency-tracking 2>&1 | tail -40)
  (cd "$WORK/magick" && make -j"$J" utilities/magick)
  cp "$WORK/magick/utilities/magick" "$OUT/magick.wasm"
}

qpdf() { # C++ with exceptions (wasi-sdk-33+), zlib + libjpeg, native crypto
  zlib; libjpeg; compat
  fetch qpdf/qpdf v$QPDF qpdf
  cmake -S "$WORK/qpdf" -B "$WORK/qpdf/b" -G Ninja -DCMAKE_TOOLCHAIN_FILE="$WASI_SDK/share/cmake/wasi-sdk-p1.cmake" \
    -DWASI_SDK_PREFIX="$WASI_SDK" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DBUILD_STATIC_LIBS=ON -DBUILD_DOC=OFF \
    -DREQUIRE_CRYPTO_NATIVE=ON -DUSE_IMPLICIT_CRYPTO=OFF -DCMAKE_PREFIX_PATH="$P" -DZLIB_ROOT="$P" \
    -DCMAKE_C_FLAGS="$EMU $EH -I$P/compat -include compat.h" -DCMAKE_CXX_FLAGS="$EMU $EH -I$P/compat -include compat.h" \
    -DCMAKE_EXE_LINKER_FLAGS="$EH -L$P/lib -lcompat -lunwind -lsetjmp $EMUL $STACK"
  cmake --build "$WORK/qpdf/b" -j"$J" --target qpdf
  cp "$WORK/qpdf/b/qpdf/qpdf" "$OUT/qpdf.wasm"
}

sevenzip() { # 7-Zip console (7zz), single-threaded (Z7_ST), without the unRAR code (DISABLE_RAR: no unRAR license restriction)
  compat; fetch ip7z/7zip $SEVENZIP 7zip
  (cd "$WORK/7zip/CPP/7zip/Bundles/Alone2" && make -j"$J" -f ../../cmpl_gcc.mak DISABLE_RAR=1 IS_X64= USE_ASM= O=b \
    CC="$CC" CXX="$CXX" CFLAGS_BASE_LIST="-c" CFLAGS_WARN_WALL= \
    LOCAL_FLAGS_ST="-DZ7_ST -DCOMPAT_CHMOD_OK -O2 $EMU $EH -I$P/compat -include compat.h" MY_ARCH= LDFLAGS_STATIC_2= LIB2="$EH -L$P/lib -lcompat -lunwind -lsetjmp $EMUL $STACK")
  cp "$WORK/7zip/CPP/7zip/Bundles/Alone2/b/7zz" "$OUT/7zz.wasm"
}

b_sqlite3() { # amalgamation + its shell; sqlite3.c turns on its WASI mode by itself (no threads, no WAL, no extensions, dot-file locks)
  compat
  if [ ! -d "$WORK/sqlite" ]; then
    curl -fsSL --retry 3 -o "$OUT/src-sqlite-amalgamation-$SQLITE.zip" "https://www.sqlite.org/$SQLITE_YEAR/sqlite-amalgamation-$SQLITE.zip"
    unzip -q "$OUT/src-sqlite-amalgamation-$SQLITE.zip" -d "$WORK" && mv "$WORK/sqlite-amalgamation-$SQLITE" "$WORK/sqlite"
  fi
  # SQLITE-SAFARI: in WASI mode the fchmod slot of the syscall table is empty, but robust_open() still calls it when a new
  # file's mode differs from the wanted one (temp files want 0600): a big ORDER BY / GROUP BY spills to a temp file and
  # traps ("call_indirect to a signature that does not match" / "null function"). Skip the call when the slot is empty.
  sed -i 's/^        osFchmod(fd, m);$/        if( aSyscall[14].pCurrent ) osFchmod(fd, m);/' "$WORK/sqlite/sqlite3.c"
  grep -q 'if( aSyscall\[14\].pCurrent ) osFchmod(fd, m);' "$WORK/sqlite/sqlite3.c" || { echo 'sqlite fchmod patch did not apply'; exit 1; }
  $CC -O2 $EMU -I"$P/compat" -include compat.h -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION -DSQLITE_OMIT_WAL \
    -DSQLITE_NOHAVE_SYSTEM -DSQLITE_OMIT_POPEN -DSQLITE_ENABLE_MATH_FUNCTIONS -DSQLITE_ENABLE_FTS5 \
    "$WORK/sqlite/shell.c" "$WORK/sqlite/sqlite3.c" -o "$OUT/sqlite3.wasm" -L"$P/lib" -lcompat $EMUL $STACK -lm
}

oniguruma() { # oniguruma 6.9.10 (BSD-2-Clause), static: regex for jq (test/match/capture/sub/gsub/scan/splits)
  [ -f "$P/lib/libonig.a" ] && return 0; compat
  dl "https://github.com/kkos/oniguruma/releases/download/v$ONIG/onig-$ONIG.tar.gz" onig
  (cd "$WORK/onig" && CFLAGS="-O2 $EMU -I$P/compat -include compat.h" ./configure --host=$T --prefix="$P" --disable-shared --enable-static 2>&1 | tail -2 &&
    make -j"$J" -C src libonig.la && make -C src install-libLTLIBRARIES install-includeHEADERS)
}

b_jq() { # jq 1.7.1 with oniguruma 6.9.10 linked statically (item 85; item 14's build had none), decNumber kept
  compat; oniguruma; dl "https://github.com/jqlang/jq/releases/download/jq-$JQ/jq-$JQ.tar.gz" jq
  (cd "$WORK/jq" && [ -f Makefile ] || CFLAGS="-O2 $EMU -I$P/compat -I$P/include -include compat.h" LDFLAGS="-L$P/lib $STACK" LIBS="-lcompat $EMUL" \
    ./configure --host=$T --disable-shared --enable-static --with-oniguruma="$P" --disable-docs --disable-valgrind --disable-maintainer-mode 2>&1 | tail -5)
  (cd "$WORK/jq" && make src/builtin.inc src/version.h && make -j"$J" jq && grep -q onig_search jq || { echo 'jq built without oniguruma'; exit 1; }) # make jq alone skips BUILT_SOURCES
  cp "$WORK/jq/jq" "$OUT/jq.wasm"
}

b_lua() { # Lua 5.4 interpreter (C setjmp/longjmp errors); io.popen and os.execute through compat's popen/system (host channel, item 78); os.tmpname, io.tmpfile report failure
  compat; dl "https://www.lua.org/ftp/lua-$LUA.tar.gz" lua
  printf '%s\n' '#include <errno.h>' '#include <setjmp.h>' '#include <string.h>' '#include <unistd.h>' 'int system(const char *);' \
    '#define l_popen(L,c,m) (fflush(NULL), popen(c,m))' '#define l_pclose(L,file) (pclose(file))' \
    '#define l_inspectstat(stat,what) if (((stat) & 0x7f) == 0) { stat = ((stat) >> 8) & 0xff; } else { stat = (stat) & 0x7f; what = "signal"; }' \
    '#define LUAI_THROW(L,c) longjmp((c)->b, 1)' '#define LUAI_TRY(L,c,a) if (setjmp((c)->b) == 0) { a }' '#define luai_jmpbuf jmp_buf' \
    '#define LUA_TMPNAMBUFSIZE 32' '#define lua_tmpnam(b,e) { strcpy(b, "/tmp/lua_XXXXXX"); e = -1; }' \
    '#define tmpfile() (errno = ENOSYS, (FILE *)0)' '#define lua_stdin_is_tty() isatty(0)' > "$WORK/lua/wasi.h"
  (cd "$WORK/lua/src" && $CC -O2 $EMU $SJLJ -I"$P/compat" -include compat.h -include ../wasi.h $(ls *.c | grep -v '^luac\.c$') \
    -o "$OUT/lua.wasm" -L"$P/lib" -lcompat -lsetjmp $EMUL $STACK -lm)
}

IZ="-DUNIX -DLARGE_FILE_SUPPORT -DHAVE_TERMIOS_H -DCOMPAT_CHMOD_OK -I$here/compat/termios -include unistd.h -include utime.h" # Info-ZIP: no configure (it runs test programs)

b_zip() { # Info-ZIP zip 3.0 (Debian's copy of the upstream tarball), no bzip2; temporary archive via compat mkstemp
  compat; dl "http://deb.debian.org/debian/pool/main/z/zip/zip_$ZIP.orig.tar.gz" zip
  (cd "$WORK/zip" && $CC -O2 $EMU -I"$P/compat" -include compat.h $IZ -I. -DHAVE_DIRENT_H -DNO_BZIP2_SUPPORT -DZIP64_SUPPORT -DNO_ASM -DUIDGID_NOT_16BIT \
    zip.c zipfile.c zipup.c fileio.c util.c globals.c crypt.c ttyio.c crc32.c zbz2err.c deflate.c trees.c unix/unix.c \
    -o "$OUT/zip.wasm" -L"$P/lib" -lcompat $EMUL $STACK)
}

b_unzip() { # Info-ZIP unzip 6.0 (Debian's copy of the upstream tarball) with Debian's security fixes, no bzip2; times are UTC (no time zones); its ztimbuf has the layout of struct utimbuf
  compat; dl "http://deb.debian.org/debian/pool/main/u/unzip/unzip_$UNZIP.orig.tar.gz" unzip
  # patches/unzip: Debian 6.0-28 fixes (CVE-2014-8139/8140/8141, CVE-2014-9636, CVE-2014-9913, CVE-2015-7696/7697,
  # CVE-2016-9844, CVE-2018-1000035, CVE-2019-13232 zip bomb with overlapped entries, CVE-2022-0529/0530); Info-ZIP license
  if [ ! -f "$WORK/unzip/.patched" ]; then
    for f in $(grep -v '^#' "$here/patches/unzip/series"); do echo "patch $f"; patch -p1 -s -d "$WORK/unzip" < "$here/patches/unzip/$f"; done
    touch "$WORK/unzip/.patched"; tar -czf "$OUT/src-unzip-$UNZIP-debian-patches.tar.gz" -C "$here/patches" unzip
  fi
  sed -i 's/^    m_time += timezone; /    m_time += 0; /' "$WORK/unzip/fileio.c"
  (cd "$WORK/unzip" && $CC -O2 $EMU -I"$P/compat" -include compat.h $IZ -I. -DDIRENT -DNO_LCHMOD -DDATE_FORMAT=DF_YMD -Wno-error=incompatible-pointer-types \
    unzip.c crc32.c crypt.c envargs.c explode.c extract.c fileio.c globals.c inflate.c list.c match.c process.c ttyio.c \
    ubz2err.c unreduce.c unshrink.c zipinfo.c unix/unix.c -o "$OUT/unzip.wasm" -L"$P/lib" -lcompat $EMUL $STACK)
}

b_rg() { # ripgrep (Rust, wasm32-wasip1): one thread (WASI has none), no PCRE2
  fetch BurntSushi/ripgrep $RG ripgrep
  rustup target add wasm32-wasip1
  (cd "$WORK/ripgrep" && env -u CC -u CXX -u AR -u RANLIB -u NM -u STRIP CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=true \
    CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS="-C link-arg=--undefined=chdir" \
    cargo build --release --locked --target wasm32-wasip1)
  cp "$WORK/ripgrep/target/wasm32-wasip1/release/rg.wasm" "$OUT/rg.wasm"
}

b_hashsum() { # md5sum, sha1sum, sha224/256/384/512sum, b2sum: one small C program of this repo (hashsum/hashsum.c, MIT), picked by its name
  $CC -O3 -Wall "$here/hashsum/hashsum.c" -o "$OUT/hashsum.wasm" $CWDL
}

b_curl() { # curl: InkShell's own curl-compatible HTTP/HTTPS client (curl/curl.c, MIT; no code of curl itself), connections through the terminal's network helper inksoc-net (item 76: /dev/tcp in wasi.js, TLS by Alpine's ssl_client)
  $CC -O2 -Wall "$here/curl/curl.c" -o "$OUT/curl.wasm" $CWDL
}

b_coreutils() { # uutils coreutils 0.8.0 (Rust, wasm32-wasip1), multicall "coreutils": the utilities upstream builds for WASI (feat_wasm), picked by argv[0] (ls, cat, cp, sort...)
  fetch uutils/coreutils $UUTILS uutils
  # item LS-LR: upstream's WASI FileInformation compares file type and size (two folders of 4096 bytes are "the same":
  # ls -R stops with "not listing already-listed directory"); the patch compares device and inode as on Unix
  grep -q 'InkShell/LS-LR' "$WORK/uutils/src/uucore/src/lib/features/fs.rs" || (cd "$WORK/uutils" && patch -p1 < "$here/patches/coreutils/fileinfo-wasi.patch")
  rustup target add wasm32-wasip1
  (cd "$WORK/uutils" && env -u CC -u CXX -u AR -u RANLIB -u NM -u STRIP CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=true \
    CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS="-C link-arg=--undefined=chdir" \
    cargo build --release --locked --target wasm32-wasip1 --no-default-features --features feat_wasm)
  cp "$WORK/uutils/target/wasm32-wasip1/release/coreutils.wasm" "$OUT/coreutils.wasm"
}

b_qjs() { # QuickJS-ng (MIT) `qjs`: JavaScript (ES2023+, modules, std/os libs, REPL), WASI build upstream supports (no threads, no atomics); compiled directly, no CMake; std.popen/pclose and os.exec (blocking) through compat's popen/system (host channel, item 79)
  compat; fetch quickjs-ng/quickjs $QJS quickjs
  # upstream leaves popen and os.exec out of WASI builds: the patch turns them on (std.popen, File.close of a pipe; os.exec -> system())
  grep -q 'InkShell' "$WORK/quickjs/quickjs-libc.c" || (cd "$WORK/quickjs" && patch -p1 < "$here/patches/quickjs/exec-wasi.patch")
  (cd "$WORK/quickjs" && $CC -O2 -fwrapv -D_GNU_SOURCE -DQJS_BUILD_LIBC $EMU -I"$P/compat" -include compat.h dtoa.c libregexp.c libunicode.c quickjs.c quickjs-libc.c gen/repl.c gen/standalone.c qjs.c \
    -o "$OUT/qjs.wasm" -L"$P/lib" -lcompat $EMUL $STACK -lm)
}

b_sed() { # uutils sed 0.3.0 (MIT, Rust, wasm32-wasip1): -n -e -f -E -i -s -z, y///, hold space, w files; one thread (WASI has none)
  fetch uutils/sed $USED uutilssed
  rustup target add wasm32-wasip1
  (cd "$WORK/uutilssed" && env -u CC -u CXX -u AR -u RANLIB -u NM -u STRIP CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=true \
    CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS="-C link-arg=--undefined=chdir" \
    cargo build --release --locked --target wasm32-wasip1 --bin sed)
  cp "$WORK/uutilssed/target/wasm32-wasip1/release/sed.wasm" "$OUT/sed.wasm"
}

b_find() { # uutils findutils 0.9.1 `find` (MIT, Rust, wasm32-wasip1; its regex crate onig_sys compiles oniguruma, BSD-2-Clause, C, with wasi-sdk); -exec/-ok/-execdir through the host channel (item 78)
  fetch uutils/findutils $UFIND uutilsfind
  # std::process has no processes on WASI: -exec runs its command through wasi.js's /dev/inksoc channel (spawn + wait)
  grep -q inksoc_status "$WORK/uutilsfind/src/find/matchers/exec.rs" || (cd "$WORK/uutilsfind" && patch -p1 < "$here/patches/findutils/exec-wasi.patch")
  # wasi.js sets the shell folder as the working directory when the program reads its environment (environ_get); find never does before it walks,
  # so a relative path would be looked up from "/": read PWD first thing in main (the only change to upstream)
  grep -q 'var_os("PWD")' "$WORK/uutilsfind/src/find/main.rs" || sed -i 's|^fn main() {|fn main() {\n    let _ = std::env::var_os("PWD"); // InkShell/WASI: makes the host set the working directory|' "$WORK/uutilsfind/src/find/main.rs"
  rustup target add wasm32-wasip1
  (cd "$WORK/uutilsfind" && env CC_wasm32_wasip1="$CC" AR_wasm32_wasip1="$AR" CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=true \
    CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS="-C link-arg=--undefined=chdir" \
    cargo build --release --locked --target wasm32-wasip1 --bin find)
  cp "$WORK/uutilsfind/target/wasm32-wasip1/release/find.wasm" "$OUT/find.wasm"
}

b_awk() { # one-true-awk (Bell Labs, MIT-style license, C): the parser comes from bison (its output is not GPL: bison's exception), maketab runs on the build host; system() and pipes ("cmd" | getline, print | "cmd") through compat (host channel, item 78)
  compat
  dl "http://deb.debian.org/debian/pool/main/o/original-awk/original-awk_$OTAWK.orig.tar.gz" awk # Debian's copy of the upstream tarball
  (cd "$WORK/awk" && bison -d awkgram.y && gcc -O1 -w maketab.c -o maketab && ./maketab awkgram.tab.h > proctab.c)
  printf '%s\n' 'int system(const char *);' > "$WORK/awk/wasi.h"
  (cd "$WORK/awk" && $CC -O2 -w $EMU $SJLJ -I"$P/compat" -include compat.h -include wasi.h -Wno-implicit-function-declaration \
    awkgram.tab.c b.c lex.c lib.c main.c parse.c proctab.c run.c tran.c -o "$OUT/awk.wasm" -L"$P/lib" -lcompat -lsetjmp $EMUL $STACK -lm)
}

liblzma() { # xz-utils 5.8 (release tarball: configure included): liblzma + the xz program, one thread (WASI has none), no scripts (GPL), no docs/translations
  [ -f "$P/lib/liblzma.a" ] && return 0; compat
  dl "https://github.com/tukaani-project/xz/releases/download/v$XZ/xz-$XZ.tar.gz" xz
  # WASI has no signals (sigaction), pipes or geteuid: the xz program only used them to stop cleanly on Ctrl-C and to warn about chown
  if [ ! -f "$WORK/xz/.patched" ]; then
    printf '%s\n' '#include "private.h"' 'volatile sig_atomic_t user_abort = 0;' 'void signals_init(void) {}' 'void signals_block(void) {}' \
      'void signals_unblock(void) {}' 'void signals_exit(void) {}' > "$WORK/xz/src/xz/signals.c"
    sed -i 's/if (pipe(user_abort_pipe))/if (0)/; s/for (unsigned i = 0; i < 2; ++i) {/for (unsigned i = 0; i < 0; ++i) {/; s/warn_fchown = geteuid() == 0;/warn_fchown = false;/; s/\bO_NONBLOCK\b/0/g' "$WORK/xz/src/xz/file_io.c"
    sed -i '0,/#include "private.h"/s//#include "private.h"\n#undef SIGALRM \/\/ no alarm(): upstream polls the clock then/' "$WORK/xz/src/xz/message.c"
    touch "$WORK/xz/.patched"
  fi
  (cd "$WORK/xz" && CFLAGS="-O2 -DCOMPAT_CHMOD_OK $EMU -I$P/compat -include compat.h" LDFLAGS="-L$P/lib $STACK" LIBS="-lcompat $EMUL" \
    ./configure --host=$T --prefix="$P" --disable-shared --enable-static --disable-threads --disable-nls --disable-scripts --disable-doc \
    --disable-lzmainfo --disable-lzmadec --disable-xzdec --disable-sandbox --disable-dependency-tracking 2>&1 | tail -5 &&
    make -j"$J" -C src/liblzma && make -C src/liblzma install >/dev/null && make -j"$J" -C src/xz xz)
}

b_xz() { # xz 5.8.1 (0BSD; xz, unxz, xzcat, lzma: by argv[0])
  liblzma
  cp "$WORK/xz/src/xz/xz" "$OUT/xz.wasm"
}

b_tar() { # libarchive 3.8 bsdtar (BSD-2/3-Clause): tar -c -x -t, -z (zlib) -J (liblzma) in the process, also zip/7z/cpio/ar formats; no openssl, xml, iconv, acl, xattr, bzip2, zstd, lz4
  zlib; liblzma; compat
  dl "https://github.com/libarchive/libarchive/releases/download/v$LIBARCHIVE/libarchive-$LIBARCHIVE.tar.gz" libarchive
  # patches/libarchive/wasi.patch: the directory walker (tar -c) needs fchdir() and dup(), which WASI lacks, and the external-program filters need fork() (BSD-2-Clause, same license as the file)
  if [ ! -f "$WORK/libarchive/.patched" ]; then
    patch -p1 -s -d "$WORK/libarchive" < "$here/patches/libarchive/wasi.patch" && touch "$WORK/libarchive/.patched"
  fi
  cmake -S "$WORK/libarchive" -B "$WORK/libarchive/b" -G Ninja -DCMAKE_TOOLCHAIN_FILE="$WASI_SDK/share/cmake/wasi-sdk-p1.cmake" \
    -DWASI_SDK_PREFIX="$WASI_SDK" -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH="$P" -DCMAKE_FIND_ROOT_PATH="$P" \
    -DENABLE_TEST=OFF -DENABLE_INSTALL=OFF -DENABLE_CPIO=OFF -DENABLE_CAT=OFF -DENABLE_UNZIP=OFF -DENABLE_TAR=ON \
    -DENABLE_OPENSSL=OFF -DENABLE_LIBXML2=OFF -DENABLE_EXPAT=OFF -DENABLE_ICONV=OFF -DENABLE_ACL=OFF -DENABLE_XATTR=OFF \
    -DENABLE_BZip2=OFF -DENABLE_ZSTD=OFF -DENABLE_LZ4=OFF -DENABLE_LZO=OFF -DENABLE_LIBB2=OFF -DENABLE_MBEDTLS=OFF -DENABLE_NETTLE=OFF \
    -DREGEX_INCLUDE_DIR="$S/include" -DHAVE_REGCOMP_LIBC=1 -DHAVE_CHOWN=1 -DHAVE_FCHOWN=1 -DHAVE_LCHOWN=1 -DHAVE_FCHMOD=1 -DHAVE_STATVFS=0 -DHAVE_FSTATVFS=0 -DHAVE_STATFS=0 -DHAVE_FSTATFS=0 -DENABLE_CNG=OFF -DENABLE_PCREPOSIX=OFF -DENABLE_PCRE2POSIX=OFF -DENABLE_LIBGCC=OFF -DENABLE_ZLIB=ON -DENABLE_LZMA=ON \
    -DZLIB_ROOT="$P" -DLIBLZMA_INCLUDE_DIR="$P/include" -DLIBLZMA_LIBRARY="$P/lib/liblzma.a" -DLZMA_INCLUDE_DIR="$P/include" -DLZMA_LIBRARY="$P/lib/liblzma.a" \
    -DCMAKE_C_FLAGS="-O2 -DCOMPAT_CHMOD_OK $EMU -I$P/compat -include compat.h" -DCMAKE_EXE_LINKER_FLAGS="-L$P/lib -lcompat $EMUL $STACK"
  cmake --build "$WORK/libarchive/b" -j"$J" --target bsdtar
  cp "$WORK/libarchive/b/bin/bsdtar" "$OUT/bsdtar.wasm"
}

b_gzip() { # gzip, gunzip, zcat: InkShell's own program (gzip/gzip.c, MIT) over zlib (zlib license), by argv[0]
  zlib
  $CC -O2 -Wall -I"$P/include" "$here/gzip/gzip.c" -o "$OUT/gzip.wasm" -L"$P/lib" -lz $CWDL
}

b_bzip2() { # bzip2 1.0.8 (bzip2 license, BSD-style): bzip2, bunzip2, bzcat by argv[0] (the program looks for "unzip"/"zcat" in its name); no signals needed beyond the emulated ones
  compat; dl "https://sourceware.org/pub/bzip2/bzip2-$BZIP2.tar.gz" bzip2
  (cd "$WORK/bzip2" && $CC -O2 -Wall -Winline -D_FILE_OFFSET_BITS=64 -DCOMPAT_CHMOD_OK $EMU -I"$P/compat" -include compat.h \
    blocksort.c huffman.c crctable.c randtable.c compress.c decompress.c bzlib.c bzip2.c -o "$OUT/bzip2.wasm" -L"$P/lib" -lcompat $EMUL $STACK)
}

b_zstd() { # zstd 1.5.7 (BSD-3-Clause; the GPL-2.0 option of its dual license is not used): zstd, unzstd, zstdcat by argv[0]; one thread (no ZSTD_MULTITHREAD), no zlib/lzma/lz4 formats, no asm
  compat; dl "https://github.com/facebook/zstd/releases/download/v$ZSTD/zstd-$ZSTD.tar.gz" zstd
  (cd "$WORK/zstd" && $CC -O2 -DZSTD_LEGACY_SUPPORT=0 -DDYNAMIC_BMI2=0 -DZSTD_DISABLE_ASM=1 -DCOMPAT_CHMOD_OK $EMU -I"$P/compat" -include compat.h \
    -Ilib -Ilib/common -Ilib/compress -Ilib/decompress -Ilib/dictBuilder -Iprograms \
    lib/common/*.c lib/compress/*.c lib/decompress/*.c lib/dictBuilder/*.c programs/*.c -o "$OUT/zstd.wasm" -L"$P/lib" -lcompat $EMUL $STACK)
}

b_bc() { # Gavin Howard's bc 7.0.3 (BSD-2-Clause; not GNU bc): bc and dc are one program, picked by argv[0]; no readline/history, no NLS, no man pages
  compat; dl "https://github.com/gavinhoward/bc/releases/download/$BC/bc-$BC.tar.gz" bc
  # WASI has no sigaction/sigsetjmp: the program's own Windows branch (signal()) handles SIGINT/SIGTERM, and setjmp stands in for sigsetjmp
  sed -i '/^bc_vm_sigaction(void)/,/^}/ s/^#ifndef _WIN32$/#if !defined(_WIN32) \&\& !defined(__wasi__)/' "$WORK/bc/src/vm.c"
  printf '#include <setjmp.h>\n#define sigjmp_buf jmp_buf\n#define sigsetjmp(j, s) setjmp(j)\n#define siglongjmp longjmp\n' > "$WORK/bc/wasi_sj.h"
  (cd "$WORK/bc" && HOSTCC=cc HOSTCFLAGS=-O2 CFLAGS="-O2 $SJLJ -include $WORK/bc/wasi_sj.h $EMU" LDFLAGS="-lsetjmp $EMUL $STACK" \
    ./configure.sh --disable-nls --disable-history --disable-man-pages --disable-generated-tests -O3 >/dev/null && make -j"$J" && cp bin/bc "$OUT/bc.wasm")
}

b_file() { # file(1) 5.46 / libmagic (BSD-2-Clause), no external decompressors; the compiled magic database (magic.mgc, made by a native file of the same version) is inside the program, gzip-compressed (file/inkmagic.c); -m FILE still works
  zlib; compat
  dl "https://astron.com/pub/file/file-$FILE.tar.gz" file
  if [ ! -f "$WORK/file/.host" ]; then # native build, only for magic.mgc
    mkdir -p "$WORK/file-host" && (cd "$WORK/file-host" && export CC=cc CXX=c++ AR=ar RANLIB=ranlib NM=nm STRIP=strip && "$WORK/file/configure" --disable-shared --disable-libseccomp --disable-zlib --disable-bzlib --disable-xzlib --disable-zstdlib --disable-lzlib >/dev/null && make -j"$J" >/dev/null && touch "$WORK/file/.host")
  fi
  mgc=$WORK/file-host/magic/magic.mgc
  { echo "static const unsigned long magic_mgc_size = $(wc -c < "$mgc");"; echo 'static const unsigned char magic_mgc_gz[] = {'
    gzip -9nc "$mgc" | od -An -v -tx1 | sed 's/ \([0-9a-f][0-9a-f]\)/0x\1,/g'; echo '};'; } > "$WORK/file/src/magic_mgc_gz.h"
  cp "$here/file/inkmagic.c" "$WORK/file/src/inkmagic.c"
  sed -i 's/if (magic_load(magic, magicfile) == -1) {/if (ink_magic_load(magic, magicfile) == -1) {/' "$WORK/file/src/file.c"
  grep -q ink_magic_load "$WORK/file/src/file.c" && sed -i '0,/^#include "file.h"/s//#include "file.h"\nint ink_magic_load(struct magic_set *, const char *);/' "$WORK/file/src/file.c"
  # file_pipe2file() (stdin to a temp file, only for external decompressors, which are off) calls dup2, and the pipe helper pipe, which WASI lacks: make them fail with ENOSYS
  printf '#include <errno.h>\n#define dup2(a, b) (errno = ENOSYS, -1)\n#define pipe(a) (errno = ENOSYS, -1)\n' > "$WORK/file/ink_file.h"
  rm -rf "$WORK/file/b" && mkdir -p "$WORK/file/b" && (cd "$WORK/file/b" && CFLAGS="-O2 -include compat.h -include $WORK/file/ink_file.h -I$P/compat $EMU" CPPFLAGS="-I$P/include" LDFLAGS="-L$P/lib" LIBS="-lcompat $EMUL" \
    ac_cv_func_mkstemp=yes ../configure --host=$T --disable-shared --enable-static --disable-libseccomp --disable-zlib --disable-bzlib --disable-xzlib --disable-zstdlib --disable-lzlib >/dev/null &&
    make -C src magic.h >/dev/null && make -C src -j"$J" libmagic.la >/dev/null &&
    $CC -O2 $EMU -I"$P/include" -Isrc -I../src -c ../src/inkmagic.c -o src/inkmagic.o &&
    make -C src -j"$J" file LIBS="inkmagic.o -lz -lcompat $EMUL $STACK" && cp src/file "$OUT/file.wasm")
}

b_less() { # less 692 (Less License, BSD-2-Clause style; the GPL-3.0 option of its dual license is not used): own termcap (xterm capabilities) and termios over host calls (less/termcap.c), size from the host or LINES/COLUMNS, built --with-secure (no shell escapes, pipes, editor, log file, tags, lesskey file: WASI has no processes)
  compat; dl "https://www.greenwoodsoftware.com/less/less-$LESS.tar.gz" less
  tc=$WORK/less-tc; mkdir -p "$tc/include" "$tc/lib"; cp "$here/less/termios.h" "$here/less/termcap.h" "$tc/include/"
  $CC -O2 -I"$tc/include" -c "$here/less/termcap.c" -o "$tc/termcap.o" && $AR rcs "$tc/lib/libtermcap.a" "$tc/termcap.o"
  printf '#include <errno.h>\n#include <setjmp.h>\n#define kill(p, s) (errno = ENOSYS, -1)\n#define sigjmp_buf jmp_buf\n#define sigsetjmp(j, s) setjmp(j)\n#define siglongjmp longjmp\n' > "$WORK/less/ink_less.h" # kill: Ctrl-Z (SIGTSTP to itself) has no job control; setjmp stands in for sigsetjmp (as in bc)
  rm -rf "$WORK/less/b" && mkdir -p "$WORK/less/b" && (cd "$WORK/less/b" && CFLAGS="-O2 $SJLJ -include compat.h -include $WORK/less/ink_less.h -I$tc/include -I$P/compat $EMU" LDFLAGS="-L$tc/lib" LIBS="-ltermcap -lsetjmp $EMUL" \
    ../configure --host=$T --with-regex=posix --with-secure >/dev/null && make -j"$J" less LDFLAGS="-L$tc/lib $STACK" && cp less "$OUT/less.wasm")
}

b_grep() { # GNU grep 3.12 (GPL-3.0-or-later; a separate catalog program, source release in the GitHub release): grep, egrep, fgrep by argv[0]; no PCRE (-P), no NLS; gnulib's own regex/dfa
  compat; dl "https://ftp.gnu.org/gnu/grep/grep-$GREP.tar.xz" grep
  # gnulib needs config.h before any system header: no -include compat.h here. What WASI lacks and gnulib calls: dup, dup2, fchdir, pipe (ENOSYS stubs;
  # grep -r walks with openat/fts without them), getdtablesize, flockfile/funlockfile (no threads); wasi-libc's own opendirat (2 args) clashes with gnulib's (4 args): gnulib's is renamed in its three files
  printf 'int dup(int);\nint dup2(int, int);\nint fchdir(int);\nint getdtablesize(void);\nint pipe(int[2]);\n#define flockfile(f) ((void)0)\n#define funlockfile(f) ((void)0)\n' > "$WORK/grep/ink_grep.h"
  printf '#include <errno.h>\nint dup(int f) { (void)f; errno = ENOSYS; return -1; }\nint dup2(int f, int g) { (void)f; (void)g; errno = ENOSYS; return -1; }\nint fchdir(int f) { (void)f; errno = ENOSYS; return -1; }\nint getdtablesize(void) { return 1024; }\nint pipe(int p[2]) { (void)p; errno = ENOSYS; return -1; }\n' > "$WORK/grep/ink_grep.c"
  $CC -O2 -c "$WORK/grep/ink_grep.c" -o "$WORK/grep/ink_grep.o"
  sed -i "s/\\bopendirat\\b\\([^.]\\)/ink_opendirat\\1/g" "$WORK/grep/lib/fts.c" "$WORK/grep/lib/opendirat.c" "$WORK/grep/lib/opendirat.h"
  # fts: no FTS_CWDFD (it duplicates descriptors with fcntl F_DUPFD_CLOEXEC, which WASI lacks): FTS_NOCHDIR, paths relative to the working directory
  sed -i 's#FTS_CWDFD | FTS_NOSTAT#FTS_NOCHDIR | FTS_NOSTAT#' "$WORK/grep/src/grep.c"
  # program name (wasi-libc leaves program_invocation_short_name empty: "(null): file: error"); egrep/fgrep links run -E/-F
  sed -i 's#^  initialize_main (&argc, &argv);#&\n  { char *b = strrchr (argv[0], 0x2f); b = b ? b + 1 : argv[0]; program_invocation_name = argv[0]; program_invocation_short_name = b;\n    if (!strcmp (b, "egrep")) matcher = setmatcher ("egrep", matcher); else if (!strcmp (b, "fgrep")) matcher = setmatcher ("fgrep", matcher); }#' "$WORK/grep/src/grep.c"
  rm -rf "$WORK/grep/b" && mkdir -p "$WORK/grep/b" && (cd "$WORK/grep/b" && CFLAGS="-O2 -DCOMPAT_CHMOD_OK $EMU -I$P/compat -include $WORK/grep/ink_grep.h" LDFLAGS="-L$P/lib $STACK" LIBS="$WORK/grep/ink_grep.o -lcompat $EMUL" \
    ac_cv_func_fchdir=yes ac_cv_func_getdtablesize=yes ac_cv_func_pipe=yes gl_cv_func_fcntl_f_dupfd_cloexec=yes gl_cv_func_dup2_works=yes gl_cv_func_fdopendir_works=yes \
    ../configure --host=$T --disable-nls --disable-perl-regexp --disable-threads --disable-assert >/dev/null &&
    make -j"$J" -C lib GL_CFLAG_GNULIB_WARNINGS= >/dev/null && make -j"$J" -C src grep GL_CFLAG_GNULIB_WARNINGS= && cp src/grep "$OUT/grep.wasm")
}

b_gawk() { # GNU Awk 5.3.2 (GPL-3.0-or-later; a separate catalog program, source release in the GitHub release; item AS2): no dynamic extensions, MPFR, readline,
  # persistent memory or NLS. WASI has no fork/pipe: PIPES_SIMULATED (gawk's own mode for systems without them) reads "cmd" | getline through popen, and the
  # write pipes (print | "cmd") use popen/pclose as gawk does on VMS/MinGW; popen, pclose and system() run the command through the host channel (compat, item 78). No |& (coprocesses).
  compat; dl "https://ftp.gnu.org/gnu/gawk/gawk-$GAWK.tar.xz" gawk
  sed -i 's/^#if defined(VMS) || defined(__MINGW32__)$/#if defined(VMS) || defined(__MINGW32__) || defined(__wasi__)/' "$WORK/gawk/io.c" "$WORK/gawk/builtin.c"
  # stdin and popen pipes of the InkShell bridge report an unknown file type (st_mode 0): readable too, or gawk says "cannot open `-'"
  grep -q '__wasi__' "$WORK/gawk/posix/gawkmisc.c" || sed -i 's#^\tcase S_IFCHR:\t/\* ttys, /dev/null, .. \*/$#\tcase 0: /* __wasi__: unknown type (a pipe of the host) */\n&#' "$WORK/gawk/posix/gawkmisc.c"
  # what WASI lacks and gawk still links: dup2 = fd_renumber (gawk reopens a closed stdin on /dev/null this way); dup only serves gawk_pclose's
  # "close() + pclose()" kludge, so it returns the same descriptor (the second close is the FILE's, its error is ignored); kill, execl: ENOSYS; getpgrp = 1
  printf '#include <errno.h>\n#include <sys/types.h>\n#include <wasi/api.h>\nint dup(int f) { return f; }\nint dup2(int f, int g) { if (f == g) return g; int e = __wasi_fd_renumber(f, g); if (e) { errno = e; return -1; } return g; }\nint kill(pid_t p, int s) { (void)p; (void)s; errno = ENOSYS; return -1; }\npid_t getpgrp(void) { return 1; }\nint execl(const char *p, const char *a, ...) { (void)p; (void)a; errno = ENOSYS; return -1; }\n' > "$WORK/gawk/ink_gawk.c"
  $CC -O2 -c "$WORK/gawk/ink_gawk.c" -o "$WORK/gawk/ink_gawk.o"
  # compat.h only at make time: force-included during configure it declares stdio, and every AC_CHECK_FUNCS test (snprintf, mkstemp...) fails.
  # configure rewrites extension/Makefile even with --disable-extensions: an empty one in the build folder
  rm -rf "$WORK/gawk/b" && mkdir -p "$WORK/gawk/b/extension" && touch "$WORK/gawk/b/extension/Makefile" && (cd "$WORK/gawk/b" && CFLAGS="-O2 $EMU $SJLJ" CPPFLAGS="-I$P/compat" \
    LDFLAGS="-L$P/lib $STACK" LIBS="$WORK/gawk/ink_gawk.o -lcompat -lsetjmp $EMUL" \
    ac_cv_func_tzset=yes ../configure --host=$T --disable-nls --disable-extensions --disable-mpfr --without-readline --disable-pma --disable-lint >/dev/null &&
    m="-O2 -DPIPES_SIMULATED $EMU $SJLJ -I$P/compat -include compat.h -Wno-implicit-function-declaration" &&
    make -j"$J" -C support CFLAGS="$m" && make -j"$J" gawk CFLAGS="$m" && cp gawk "$OUT/gawk.wasm")
}

b_dash() { # dash 0.5.12 (BSD-3-Clause; items SH-WASM, SH-WASM2): the POSIX shell as WebAssembly. No fork in WebAssembly (dash/wasi.patch):
  # commands start through the host channel (dash/ink_dash.c: spawn, wait, kill, dup, dup2, pipe over /dev/inksoc); a sub-shell ($(...), ( ), &,
  # a builtin in a pipeline) is a new dash started with the command's text and this shell's state (dash/ink_sub.c).
  # Signals: only signal()/raise() (wasi-libc emulation); no job control (JOBS=0); no line editing (libedit).
  compat; dl "http://gondor.apana.org.au/~herbert/dash/files/dash-$DASH.tar.gz" dash
  echo "6a474ac46e8b0b32916c4c60df694c82058d3297d8b385b74508030ca4a8f28a  $OUT/src-dash-$DASH.tar.gz" | sha256sum -c -
  grep -q ink_dash_spawn "$WORK/dash/src/jobs.c" || patch -d "$WORK/dash" -p1 < "$here/dash/wasi.patch"
  cp "$here/dash/ink_sub.c" "$WORK/dash/src/" # fork emulation, included at the end of jobs.c (SH-WASM2b)
  cp "$here/dash/ink_dash.h" "$P/compat/"; $CC -O2 $EMU -I"$P/compat" -c "$here/dash/ink_dash.c" -o "$WORK/dash/ink_dash.o"
  # compat.h and ink_dash.h only at make time (forced during configure they break its function checks); mksignames etc. run on the build host
  (cd "$WORK/dash" && [ -f Makefile ] || CC_FOR_BUILD=cc CFLAGS="-O2 $EMU" LIBS="$EMUL" ./configure --host=$T --build=x86_64-linux-gnu --without-libedit --disable-lineno >/dev/null) &&
  # builtins.def is the C preprocessor's output of builtins.def.in: made first without the forced headers
  (cd "$WORK/dash/src" && make builtins.def CFLAGS="-O2 -DJOBS=0 $EMU" >/dev/null) &&
  (cd "$WORK/dash" && make -j"$J" CFLAGS="-O2 -DJOBS=0 $EMU $SJLJ -I$P/compat -include compat.h -include ink_dash.h -Wno-implicit-function-declaration" \
    LDFLAGS="-L$P/lib $STACK" LIBS="$WORK/dash/ink_dash.o -lcompat -lsetjmp $EMUL" >/dev/null && cp src/dash "$OUT/dash.wasm")
}

b_nano() { # GNU nano 8.3 (GPL-3.0-or-later; a separate catalog program, source release in the GitHub release) over ncurses 6.5 (MIT-style license; terminal database = the built-in xterm-256color entry); termios/ioctl size over host calls (nano/tty.c); ASCII (no UTF-8), no spell checker, no ^T execute (no fork/pipe), no libmagic/mouse/browser
  compat; dl "https://ftp.gnu.org/gnu/ncurses/ncurses-$NCURSES.tar.gz" ncurses; dl "https://ftp.gnu.org/gnu/nano/nano-$NANO.tar.xz" nano
  tc=$WORK/nano-tc; mkdir -p "$tc/include" "$tc/lib"; cp "$here/nano/termios.h" "$here/nano/ink_nano.h" "$here/nano/ink_lib.h" "$tc/include/"
  $CC -O2 $EMU -include "$tc/include/ink_nano.h" -I"$tc/include" -c "$here/nano/tty.c" -o "$tc/tty.o" && $AR rcs "$tc/lib/libinktty.a" "$tc/tty.o"
  # ncurses: static, no widec, no database (the xterm-256color entry is compiled in, by the build host's tic/infocmp)
  rm -rf "$WORK/ncurses/b" && mkdir -p "$WORK/ncurses/b" && (cd "$WORK/ncurses/b" && CFLAGS="-O2 $EMU -include $tc/include/ink_nano.h -I$tc/include" LDFLAGS="-L$tc/lib" LIBS="-linktty $EMUL" CC_FOR_BUILD=cc \
    ../configure --host=$T --prefix="$tc/ncp" --without-progs --without-tests --without-manpages --without-cxx --without-cxx-binding --without-ada --disable-database --with-fallbacks=xterm-256color \
      --with-tic-path=/usr/bin/tic --with-infocmp-path=/usr/bin/infocmp --without-shared --without-debug --without-gpm --without-sysmouse --disable-widec --disable-home-terminfo --disable-leaks \
      --without-pthread --disable-stripping --disable-rpath --enable-pc-files=no --without-dlsym --disable-echo >/dev/null &&
    make -j"$J" -C include >/dev/null && make -j"$J" -C ncurses >/dev/null && make -C include install >/dev/null && make -C ncurses install >/dev/null)
  # gnulib (nano's lib/): no config.h-less system headers before config.h; what WASI lacks is stubbed (nano/tty.c) or cached as present; three gnulib files replaced by stubs (no rlimit, no sigaction struct of its own)
  printf '#include <config.h>\n#include <unistd.h>\nint getdtablesize (void) { return 1024; }\n' > "$WORK/nano/lib/getdtablesize.c"
  printf '#include <config.h>\n' > "$WORK/nano/lib/sig-handler.c"; printf '#include <config.h>\n' > "$WORK/nano/lib/sigaction.c"
  rm -rf "$WORK/nano/b" && mkdir -p "$WORK/nano/b" && (cd "$WORK/nano/b" && CFLAGS="-O2 $EMU -include $tc/include/ink_lib.h -I$P/compat -I$tc/include" CPPFLAGS="-I$tc/ncp/include -I$tc/ncp/include/ncurses" LDFLAGS="-L$tc/lib -L$tc/ncp/lib -L$P/lib $STACK" LIBS="-linktty -lcompat $EMUL" \
    NCURSES_CFLAGS="-I$tc/ncp/include/ncurses" NCURSES_LIBS="-L$tc/ncp/lib -lncurses" \
    gl_cv_func_fcntl_f_dupfd_cloexec=yes gl_cv_func_fcntl_f_dupfd_works=yes gl_cv_func_getdtablesize_works=yes ac_cv_func_sigaction=yes ac_cv_func_sigprocmask=yes ac_cv_func_dup2=yes gl_cv_func_dup2_works=yes ac_cv_func_pipe=yes ac_cv_func_fchdir=yes ac_cv_func_getdtablesize=yes \
    ../configure --host=$T --disable-nls --disable-utf8 --disable-libmagic --disable-speller --disable-browser --disable-threads --disable-mouse >/dev/null &&
    make -j"$J" -C lib GL_CFLAG_GNULIB_WARNINGS= >/dev/null &&
    printf '#define COMPAT_CHMOD_OK 1\n#include <compat.h>\n#include <ink_nano.h>\n' >> config.h && # after gnulib's config.h part: the system headers it wants first
    make -j"$J" -C src nano GL_CFLAG_GNULIB_WARNINGS= CFLAGS="-O2 $EMU -I$P/compat -I$tc/include" >/dev/null && cp src/nano "$OUT/nano.wasm")
}

b_git() { # git 2.47 (GPL-2.0-only; a separate catalog program, source release in the GitHub release): every builtin in one program; no threads, no curl/https (clone/fetch/push over https: apk add --x86 git), no perl/python/tcl commands, no gettext/iconv; child processes (pager, editor, hooks, git maintenance) through the host channel (git/ink_git.c: start_command over compat_spawn); pager off by default (cat), core.filemode false (WASI has no permission bits)
  compat; zlib; dl "https://mirrors.edge.kernel.org/pub/software/scm/git/git-$GIT.tar.xz" git
  g=$WORK/git; cp "$here/git/ink_git.c" "$g/compat/ink_git.c"
  # start_command: the host starts the child and makes its pipes (WASI has no fork/pipe): ink_start_command in compat/ink_git.c
  grep -q ink_start_command "$g/run-command.c" || sed -i '/^int start_command(struct child_process \*cmd)$/,/^\tconst char \*str;$/ s/^\tconst char \*str;$/&\n#ifdef __wasi__\n\treturn ink_start_command(cmd);\n#endif/' "$g/run-command.c"
  grep -q ink_start_command "$g/run-command.c"
  # no "git maintenance run --auto" after commit/merge unless maintenance.auto is set (each run is one more WebAssembly process)
  sed -i 's/^\tif (!git_config_get_bool("maintenance.auto", &enabled) &&$/\tif (git_config_get_bool("maintenance.auto", \&enabled))\n\t\tenabled = 0;\n\tif (!enabled \&\&/' "$g/run-command.c"
  grep -q '^		enabled = 0;$' "$g/run-command.c"
  # merge: "git stash create" (a child process) only when there are local changes to keep; with none it makes no stash anyway
  sed -i 's/^\tif (save_state(&stash))$/\tif ((has_unstaged_changes(the_repository, 1) || has_uncommitted_changes(the_repository, 1)) \&\& save_state(\&stash))/' "$g/builtin/merge.c"
  grep -q 'has_unstaged_changes(the_repository, 1) ||' "$g/builtin/merge.c"
  # pager: only GIT_PAGER or core.pager start one (the terminal's $PAGER is less, a child process): by default git writes straight to the terminal
  sed -i 's/^\t\tpager = getenv("PAGER");$/\t\tpager = NULL;/' "$g/pager.c"; ! grep -q 'getenv("PAGER")' "$g/pager.c"
  # init: no warning when the templates folder is missing (the catalog installs the program only)
  sed -i 's/^\t\twarning(_("templates not found in %s"), template_dir);$/\t\tif (errno != ENOENT)\n&/' "$g/setup.c"
  # 2.47's NO_UNIX_SOCKETS stand-in for credential-cache lacks the repository argument every builtin got
  sed -i 's/^int cmd_credential_cache(int argc, const char \*\*argv, const char \*prefix)$/int cmd_credential_cache(int argc, const char **argv, const char *prefix, struct repository *repo UNUSED)/' "$g/builtin/credential-cache.c"
  cat > "$g/config.mak" <<EOF
CC = $CC
AR = $AR
CFLAGS = -O2 $EMU -DCOMPAT_CHMOD_OK -I$here/git/include -I$P/compat -I$here/compat/termios -I$P/include -include $here/git/ink_git.h
LDFLAGS = -L$P/lib $STACK
EXTLIBS = -lcompat $EMUL
ZLIB_PATH = $P
prefix = /usr/local
sysconfdir = /etc
NO_PTHREADS = YesPlease
NO_MMAP = YesPlease
NO_OPENSSL = YesPlease
NO_CURL = YesPlease
NO_EXPAT = YesPlease
NO_GETTEXT = YesPlease
NO_ICONV = YesPlease
NO_PERL = YesPlease
NO_PYTHON = YesPlease
NO_TCLTK = YesPlease
NO_UNIX_SOCKETS = YesPlease
NO_IPV6 = YesPlease
NO_SETITIMER = YesPlease
NO_STRUCT_ITIMERVAL = YesPlease
NO_TRUSTABLE_FILEMODE = YesPlease
NO_SYMLINK_HEAD = YesPlease
NO_INSTALL_HARDLINKS = YesPlease
NO_POSIX_GOODIES = UnfortunatelyYes
NO_INITGROUPS = YesPlease
NO_MKDTEMP = YesPlease
NO_STRCASESTR = YesPlease
NO_REGEX = YesPlease
NO_GECOS_IN_PWENT = YesPlease
HAVE_CLOCK_GETTIME = YesPlease
HAVE_CLOCK_MONOTONIC = YesPlease
HAVE_GETDELIM = YesPlease
HAVE_ALLOCA_H = YesPlease
CSPRNG_METHOD = getentropy
OBJECT_CREATION_MODE = 1
DEFAULT_PAGER = cat
SHELL_PATH = /bin/sh
COMPAT_OBJS += compat/ink_git.o
EOF
  (cd "$g" && make -k -j"$J" uname_S=WASI uname_M=wasm32 uname_O=WASI uname_R=1 uname_P=wasm32 uname_V=1 V=1 git >"$WORK/git-make.log" 2>&1 || { grep -n "error" "$WORK/git-make.log" | head -40; tail -5 "$WORK/git-make.log"; exit 1; }
    cp git "$OUT/git.wasm")
}

b_make() { # GNU make 4.4.1 (GPL-3.0-or-later; a separate catalog program, source release in the GitHub release): recipes run through the host channel /dev/inksoc (make/ink_make.c: child_execute_job, exec_command and $(shell) over compat_spawn/waitpid, item 78); -j N inside one make (wait/nohang of the host), no job server for sub-makes (no pipe), no load/guile/NLS
  compat; dl "https://ftp.gnu.org/gnu/make/make-$GMAKE.tar.gz" make
  m=$WORK/make
  grep -q ink_child_execute_job "$m/src/job.c" || {
    # child_execute_job / exec_command: the host starts the child (WASI has no fork/exec); the code after the hook stays for other systems
    sed -i '/^child_execute_job (struct childbase \*child, int good_stdin, char \*\*argv)$/{n;s/^{$/{\n#ifdef __wasi__\n  { extern pid_t ink_child_execute_job (struct childbase *, int, char **); return ink_child_execute_job (child, good_stdin, argv); }\n#endif/}' "$m/src/job.c"
    sed -i '/^exec_command (char \*\*argv, char \*\*envp)$/{n;s/^{$/{\n#ifdef __wasi__\n  { extern void ink_exec_command (char **, char **); ink_exec_command (argv, envp); }\n#endif/}' "$m/src/job.c"
    cat "$here/make/ink_make.c" >> "$m/src/job.c"
    # $(shell ...): no pipe(); the child's stdout pipe comes back from the host (ink_shell_fd)
    sed -i 's/^  if (pipe (pipedes) < 0)$/#ifdef __wasi__\n  { extern int ink_shell_pipe (int *); if (ink_shell_pipe (pipedes) < 0) abort (); }\n  if (0)\n#else\n&\n#endif/' "$m/src/function.c"
    sed -i 's/^  pid = child_execute_job (&child, 1, command_argv);$/&\n#ifdef __wasi__\n  { extern int ink_shell_fd; pipedes[0] = ink_shell_fd; }\n#endif/' "$m/src/function.c"
    # main with envp is not a WASI entry point (wasi-libc calls main(argc, argv) only): environ instead
    sed -i 's/^main (int argc, char \*\*argv, char \*\*envp)$/#ifdef __wasi__\nmain (int argc, char **argv)\n#define envp environ\n#else\n&\n#endif/' "$m/src/main.c"
    # glob's mock dirent: wasi-libc's d_name is a flexible array (no sizeof)
    sed -i 's/size_t sz = sizeof (\*d) - sizeof (d->d_name) + len;/size_t sz = offsetof (struct dirent, d_name) + len;/' "$m/src/dir.c"
  }
  [ "$(grep -c 'ink_child_execute_job (child' "$m/src/job.c")" -ge 1 ] && grep -q 'ink_exec_command (argv' "$m/src/job.c" && grep -q 'pipedes\[0\] = ink_shell_fd' "$m/src/function.c" && grep -q '^#define envp environ$' "$m/src/main.c"
  printf '#include <errno.h>\n#include <stddef.h>\n#define vfork fork\nint dup(int);\nint dup2(int, int);\nint getdtablesize(void);\nint kill(pid_t, int);\nint pipe(int[2]);\n#include <string.h>\n#include <signal.h>\n#define SIG_BLOCK 0\n#define SIG_UNBLOCK 1\n#define SIG_SETMASK 2\n#define sigemptyset(s) (memset((s), 0, sizeof *(s)), 0)\n#define sigaddset(s, n) ((void)(s), (void)(n), 0)\n#define sigprocmask(h, s, o) ((void)(h), (void)(s), (void)(o), 0)\n' > "$m/ink_make.h" # no signal masks in WASI (nothing to block: signals are not delivered)
  rm -rf "$m/b" && mkdir -p "$m/b" && (cd "$m/b" && CFLAGS="-O2 $EMU -I$P/compat" LDFLAGS="-L$P/lib $STACK" LIBS="-lcompat $EMUL" \
    ../configure --host=$T --disable-nls --disable-job-server --disable-posix-spawn --disable-load --without-guile >/dev/null &&
    make -j"$J" CFLAGS="-O2 -D_GNU_SOURCE -DNO_OUTPUT_SYNC $EMU -I$P/compat -include compat.h -include $m/ink_make.h" >"$WORK/make-make.log" 2>&1 || { grep -n "error" "$WORK/make-make.log" | head -40; tail -20 "$WORK/make-make.log"; exit 1; }
    cp make "$OUT/make.wasm")
}

b_vim() { # Vim 9.1 (Vim license: charityware, GPL-compatible; a separate catalog program): normal features, no GUI/X11/channels/jobs/terminal/scripting languages; builtin terminal entries (no termcap library); raw keys and window size through the host's "inksoc" imports (vim/ink_term.c); no fork: :! and :shell report failure; no runtime files (VIMINIT in the program turns nocompatible on)
  compat
  fetch vim/vim v$VIM vim
  v=$WORK/vim/src
  if [ ! -f "$P/lib/libtinfo.a" ]; then # configure insists on a terminal library to link with; HAVE_TGETENT is undone below, so this one is never used
    echo 'int tgetent(char *b, const char *n) { (void)b; (void)n; return 0; }' > "$WORK/tinfo.c"
    $CC -O2 -c "$WORK/tinfo.c" -o "$WORK/tinfo.o" && $AR rcs "$P/lib/libtinfo.a" "$WORK/tinfo.o"
  fi
  $CC -O2 -I"$here/vim/include" -I"$here/vim" -c "$here/vim/ink_term.c" -o "$WORK/ink_term.o" && $AR rcs "$P/lib/libinkterm.a" "$WORK/ink_term.o"
  VCF="-O2 $EMU -I$here/vim/include -I$P/compat -include compat.h -include $here/vim/ink_vim.h"
  (cd "$v" && make distclean >/dev/null 2>&1 || true
    CFLAGS="$VCF" CPPFLAGS="$VCF" LDFLAGS="-L$P/lib $STACK" LIBS="-lcompat -linkterm $EMUL" \
    vim_cv_toupper_broken=no vim_cv_terminfo=yes vim_cv_tgetent=zero vim_cv_getcwd_broken=no vim_cv_stat_ignores_slash=no \
    vim_cv_memmove_handles_overlap=yes vim_cv_memcpy_handles_overlap=no vim_cv_bcopy_handles_overlap=no \
    vim_cv_timer_create=no vim_cv_timer_create_with_lrt=no vim_cv_timer_create_works=no vim_cv_ipv4_networking=no vim_cv_ipv6_networking=no \
    vim_cv_uname_output=Linux vim_cv_uname_r_output=6 vim_cv_uname_m_output=x86_64 \
    ./configure --host=$T --build=x86_64-linux-gnu --with-features=normal --disable-gui --without-x --disable-channel --disable-terminal \
      --disable-netbeans --disable-nls --disable-acl --disable-gpm --disable-sysmouse --disable-selinux --disable-canberra --disable-libsodium \
      --disable-darwin --disable-smack --disable-xim --disable-fontset --disable-icon-cache-update --disable-desktop-database-update \
      --disable-perlinterp --disable-pythoninterp --disable-python3interp --disable-rubyinterp --disable-luainterp --disable-tclinterp --disable-mzschemeinterp \
      --disable-cscope --with-tlib=tinfo --enable-fail-if-missing=no >"$WORK/vim-configure.log" 2>&1 || { tail -60 "$WORK/vim-configure.log"; exit 1; }
    # no termcap library (builtin terminal entries), no dlopen, no gettimeofday (that switches off reltime/timers/profile, which need setitimer);
    # osdef.h (prototypes configure derives from the host's headers) is left empty: wasi-libc's headers are right
    sed -i 's/^#define HAVE_TGETENT 1/\/* #undef HAVE_TGETENT *\//; s/^#define TERMINFO 1/\/* #undef TERMINFO *\//; s/^#define HAVE_DLOPEN 1/\/* #undef HAVE_DLOPEN *\//; s/^#define HAVE_DLSYM 1/\/* #undef HAVE_DLSYM *\//; s/^#define HAVE_GETTIMEOFDAY 1/\/* #undef HAVE_GETTIMEOFDAY *\//' auto/config.h
    : > auto/osdef.h
    sed -i 's/^    mch_early_init();$/    mch_early_init();\n    ink_defaults();/' main.c; grep -q ink_defaults main.c
    sed -i 's/^    return statb.st_mode;$/    return statb.st_mode | 0600; \/* WASI stat has no permission bits: without this every file is read-only *\//' os_unix.c; grep -q '| 0600' os_unix.c
    sed -i 's/\(define mch_stat(n, p)\)\tstat(/\1\tink_stat(/; s/\(define mch_fstat(n, p)\)\tfstat(/\1\tink_fstat(/' macros.h; grep -q ink_stat macros.h; grep -q ink_fstat macros.h
    make -j"$J" vim LIBS="-lm -lcompat -linkterm $EMUL" CC="$CC" >"$WORK/vim-make.log" 2>&1 || { grep -n "error" "$WORK/vim-make.log" | head -30; tail -5 "$WORK/vim-make.log"; exit 1; }
    cp vim "$OUT/vim.wasm")
}

b_diffutils() { # GNU diffutils 3.12 (GPL-3.0-or-later; a separate catalog program, source release in the GitHub release): diff, cmp, diff3, sdiff; no NLS. diff3 and sdiff run diff through popen (the host process channel): WASI has no fork. Stack is 8 MB (diff of a big file used to abort on the 1 MB default).
  compat; dl "https://ftp.gnu.org/gnu/diffutils/diffutils-$DIFFUTILS.tar.xz" diffutils
  d=$WORK/diffutils
  # what WASI lacks and gnulib may call: dup, dup2, fchdir, pipe, getdtablesize (ENOSYS); flockfile has no threads
  printf 'int dup(int);\nint dup2(int, int);\nint fchdir(int);\nint getdtablesize(void);\nint pipe(int[2]);\n#define flockfile(f) ((void)0)\n#define funlockfile(f) ((void)0)\n' > "$d/ink_diff.h"
  printf '#include <errno.h>\nint dup(int f) { (void)f; errno = ENOSYS; return -1; }\nint dup2(int f, int g) { (void)f; (void)g; errno = ENOSYS; return -1; }\nint fchdir(int f) { (void)f; errno = ENOSYS; return -1; }\nint getdtablesize(void) { return 1024; }\nint pipe(int p[2]) { (void)p; errno = ENOSYS; return -1; }\n' > "$d/ink_diff.c"
  $CC -O2 -c "$d/ink_diff.c" -o "$d/ink_diff.o"
  # sdiff without -o replaces itself by execvp("diff"). WASI cannot exec: run that diff through system() (host channel) and leave with its status.
  python3 - "$d/src/sdiff.c" << 'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
t = p.read_text()
old = """      diffarg (nullptr);
      execvp (diffargv[0], (char **) diffargv);
      perror_fatal (squote (0, diffargv[0]));"""
new = """      diffarg (nullptr);
#if ! HAVE_WORKING_FORK
      {
        char *command = system_quote_argv (SCI_SYSTEM, (char **) diffargv);
        int st = system (command);
        if (st == -1)
          perror_fatal (command);
        free (command);
        exit ((st & 0xff) == 0 ? (st >> 8) & 0xff : 2);
      }
#else
      execvp (diffargv[0], (char **) diffargv);
      perror_fatal (squote (0, diffargv[0]));
#endif"""
if old not in t:
    if "HAVE_WORKING_FORK" in t and "system_quote_argv (SCI_SYSTEM, (char **) diffargv)" in t:
        sys.exit(0)
    raise SystemExit("sdiff.c: execvp block not found")
p.write_text(t.replace(old, new, 1))
PY
  # WASI's NSIG is 65. Gnulib's fallback sigset is a 32-bit mask and will not compile (verify_NSIG_constraint).
  python3 - "$d/lib/signal.in.h" << 'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
t = p.read_text()
old = "#  ifndef NSIG\n#   define NSIG 32\n#  endif\n"
new = "#  undef NSIG\n#  define NSIG 32\n"
if old not in t:
    if new not in t:
        raise SystemExit("signal.in.h: NSIG block not found")
else:
    p.write_text(t.replace(old, new, 1))
PY
  # WASI defines SIGCHLD, so gnulib's Windows sigaction replacement refuses to compile.
  # There is still no sigaction in wasi-libc: keep the replacement (signal() underneath).
  sed -i 's/# error "Revisit the assumptions made in the sigaction module"/\/\* WASI defines SIGCHLD but has no sigaction: keep gnulib'\''s replacement. *\//' "$d/lib/sigaction.c"
  rm -rf "$d/b" && mkdir -p "$d/b" && (cd "$d/b" && CFLAGS="-O2 -DCOMPAT_CHMOD_OK $EMU $SJLJ -I$P/compat -include $d/ink_diff.h" LDFLAGS="-L$P/lib $STACK" LIBS="$d/ink_diff.o -lcompat -lsetjmp $EMUL" \
    ac_cv_func_fork_works=no ac_cv_func_vfork_works=no ac_cv_func_fchdir=yes ac_cv_func_getdtablesize=yes ac_cv_func_pipe=yes ac_cv_func_dup2=yes \
    gl_cv_func_fcntl_f_dupfd_cloexec=yes gl_cv_func_dup2_works=yes gl_cv_func_fdopendir_works=yes \
    gl_cv_func_strcasecmp_works=yes gl_cv_func_getopt_posix=yes \
    ../configure --host=$T --disable-nls --disable-rpath --disable-gcc-warnings >"$WORK/diff-configure.log" 2>&1 || { tail -80 "$WORK/diff-configure.log"; exit 1; }
    # popen/pclose/system and tzset: after config.h (gnulib wants that first). compat.h is the host process channel.
    cfg=lib/config.h; [ -f "$cfg" ] || cfg=config.h
    printf '\n#include <compat.h>\n' >> "$cfg"
    make -j"$J" -C lib GL_CFLAG_GNULIB_WARNINGS= >"$WORK/diff-lib.log" 2>&1 || { grep -n "error:" "$WORK/diff-lib.log" | head -40; tail -20 "$WORK/diff-lib.log"; exit 1; }
    make -j"$J" -C src cmp diff diff3 sdiff GL_CFLAG_GNULIB_WARNINGS= >"$WORK/diff-src.log" 2>&1 || { grep -n "error:" "$WORK/diff-src.log" | head -40; tail -30 "$WORK/diff-src.log"; exit 1; }
    cp src/diff "$OUT/diff.wasm" && cp src/cmp "$OUT/cmp.wasm" && cp src/diff3 "$OUT/diff3.wasm" && cp src/sdiff "$OUT/sdiff.wasm")
}

b_patch() { # GNU patch 2.8.1 (GPL-3.0-or-later; a separate catalog program, source release in the GitHub release): apply a diff; no NLS. Same WASI stubs as diffutils (dup/pipe/fchdir); gnulib opendirat renamed (it clashes with wasi-libc's).
  compat; dl "https://ftp.gnu.org/gnu/patch/patch-$PATCH.tar.xz" patch
  g=$WORK/patch
  printf 'typedef unsigned long rlim_t;\nstruct rlimit { rlim_t rlim_cur; rlim_t rlim_max; };\n#define RLIMIT_NOFILE 7\n#define RLIM_INFINITY (~0UL)\nint dup(int);\nint dup2(int, int);\nint fchdir(int);\nint getdtablesize(void);\nint pipe(int[2]);\nint getrlimit(int, struct rlimit *);\n#define flockfile(f) ((void)0)\n#define funlockfile(f) ((void)0)\n' > "$g/ink_patch.h"
  # no COMPAT_CHMOD_OK: gnulib's rpl_chmod #undefs that macro and then calls chmod, which wasi-libc does provide
  # getrlimit: WASI has no rlimit. safe.c only uses it to size a dirfd cache and already falls back when it fails.
  printf '#include <errno.h>\n#include "ink_patch.h"\nint dup(int f) { (void)f; errno = ENOSYS; return -1; }\nint dup2(int f, int g) { (void)f; (void)g; errno = ENOSYS; return -1; }\nint fchdir(int f) { (void)f; errno = ENOSYS; return -1; }\nint getdtablesize(void) { return 1024; }\nint pipe(int p[2]) { (void)p; errno = ENOSYS; return -1; }\nint getrlimit(int r, struct rlimit *l) { (void)r; (void)l; errno = ENOSYS; return -1; }\n' > "$g/ink_patch.c"
  $CC -O2 -c "$g/ink_patch.c" -o "$g/ink_patch.o"
  sed -i "s/\\bopendirat\\b\\([^.]\\)/ink_opendirat\\1/g" "$g/lib/backupfile.c" "$g/lib/opendirat.c" "$g/lib/opendirat.h"
  # WASI has no permission bits (fchmodat/fchmod are ENOSYS): patch's "set the permissions of the new file" step is a no-op that succeeds
  sed -i 's/return fchmodat (dirfd, pathname, mode, 0);/(void) dirfd; (void) pathname; (void) mode; return 0;/' "$g/src/safe.c"
  sed -i 's/(tofd < 0 ? safe_chmod (to, mode) : fchmod (tofd, mode)) < 0/(tofd < 0 ? safe_chmod (to, mode) : 0) < 0/' "$g/src/util.c"
  grep -q "(void) dirfd; (void) pathname" "$g/src/safe.c" && grep -q "safe_chmod (to, mode) : 0" "$g/src/util.c"
  if [ -f "$g/lib/sigaction.c" ]; then
    sed -i 's/# error "Revisit the assumptions made in the sigaction module"/\/\* WASI defines SIGCHLD but has no sigaction: keep gnulib'\''s replacement. *\//' "$g/lib/sigaction.c"
  fi
  python3 - "$g/lib/signal.in.h" << 'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
t = p.read_text()
old = "#  ifndef NSIG\n#   define NSIG 32\n#  endif\n"
new = "#  undef NSIG\n#  define NSIG 32\n"
if old not in t:
    if new not in t:
        raise SystemExit("signal.in.h: NSIG block not found")
else:
    p.write_text(t.replace(old, new, 1))
PY
  rm -rf "$g/b" && mkdir -p "$g/b" && (cd "$g/b" && CFLAGS="-O2 $EMU $SJLJ -I$P/compat -include $g/ink_patch.h" LDFLAGS="-L$P/lib $STACK" LIBS="$g/ink_patch.o -lcompat -lsetjmp $EMUL" \
    ac_cv_func_fork_works=no ac_cv_func_vfork_works=no ac_cv_func_fchdir=yes ac_cv_func_getdtablesize=yes ac_cv_func_pipe=yes ac_cv_func_dup2=yes \
    gl_cv_func_fcntl_f_dupfd_cloexec=yes gl_cv_func_dup2_works=yes gl_cv_func_fdopendir_works=yes \
    gl_cv_func_strcasecmp_works=yes gl_cv_func_getopt_posix=yes \
    ../configure --host=$T --disable-nls --disable-rpath --disable-gcc-warnings >"$WORK/patch-configure.log" 2>&1 || { tail -80 "$WORK/patch-configure.log"; exit 1; }
    cfg=lib/config.h; [ -f "$cfg" ] || cfg=config.h
    printf '\n#include <compat.h>\n' >> "$cfg"
    # cross guess said GETGROUPS_T is int; the declaration uses gid_t (unsigned)
    sed -i 's/^#define GETGROUPS_T int$/#define GETGROUPS_T gid_t/' "$cfg"
    make -j"$J" -C lib GL_CFLAG_GNULIB_WARNINGS= >"$WORK/patch-lib.log" 2>&1 || { grep -n "error:" "$WORK/patch-lib.log" | head -40; tail -20 "$WORK/patch-lib.log"; exit 1; }
    make -j"$J" -C src patch GL_CFLAG_GNULIB_WARNINGS= >"$WORK/patch-src.log" 2>&1 || { grep -n "error:" "$WORK/patch-src.log" | head -40; tail -30 "$WORK/patch-src.log"; exit 1; }
    cp src/patch "$OUT/patch.wasm")
}

b_openssl() { # OpenSSL 3.5 `openssl` command (Apache-2.0): dgst, enc, rand, genpkey, req, x509, passwd, base64, pkey, verify...; no sockets (no s_client/s_server: TLS goes through the x86 helper), no threads, no engines, no asm, no tests/docs; random bytes from WASI random_get
  compat; dl "https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL/openssl-$OPENSSL.tar.gz" openssl
  g=$WORK/openssl
  # `openssl speed` times itself with alarm()/fork: WASI has neither, so it runs without them (HAVE_FORK=0, alarm is a no-op: speed -seconds is not honored)
  printf '#include <compat.h>\n#define alarm(s) ((void)(s), 0u)\n' > "$g/ink_openssl.h"
  (cd "$g" && CFLAGS="-O2 $EMU -I$P/compat -include $g/ink_openssl.h -DHAVE_FORK=0" LDFLAGS="-L$P/lib $STACK" ./Configure linux-generic32 no-asm no-threads no-sock no-dso no-shared no-afalgeng no-ui-console no-tests no-docs no-engine no-async no-secure-memory no-ktls no-comp no-module no-atexit no-autoload-config \
      -lcompat $EMUL --prefix=/usr/local --openssldir=/etc/ssl >"$WORK/openssl-configure.log" 2>&1 || { tail -40 "$WORK/openssl-configure.log"; exit 1; }
    make -j"$J" build_programs >"$WORK/openssl-make.log" 2>&1 || { grep -n "error" "$WORK/openssl-make.log" | head -40; tail -20 "$WORK/openssl-make.log"; exit 1; }
    cp apps/openssl "$OUT/openssl.wasm")
}

b_python3_sci() { b_python3_312 sci; } # PY-NUMPY: python3 + NumPy 1.26.4 (BSD-3-Clause) built in, a second catalog program (python3-sci.wasm)
b_python3_312() { # python3-sci (NumPy 1.26 needs 3.12; python3 itself is b_python3 below, PY-FAST2) = CPython 3.12.0 (PSF-2.0) from VMware Labs' libpython (the same build as the earlier catalog python3, stdlib zip
  # inside by wasi-vfs) + Pillow 11.3.0 (MIT-CMU) with libjpeg-turbo 3.0.4 (IJG/BSD-3-Clause/zlib), FreeType 2.13.3 (FTL option of its
  # dual license, not the GPL one), libwebp 1.5.0 (BSD-3-Clause) and libtiff 4.7.0 (libtiff license); zlib comes in libpython.
  # WASI has no dlopen: Pillow's C modules (_imaging, _imagingft, _webp, _imagingmath, _imagingmorph) are built-in modules
  # (python/main.c), its Python package is in the packed /usr/local/lib/python3.12/site-packages. libpython and the C library are
  # wasi-sdk 20's; the new code is compiled by wasi-sdk 33's clang ($WASI_SDK) over that sysroot with setjmp/longjmp as wasm
  # exception handling (exnref, python/shim/setjmp.h + wasi-sdk 33's libsetjmp), so a fatal libjpeg error is a Python OSError (item 86).
  # wasi-vfs 0.4.0's packer (an old wizer) takes no wasm exceptions: the stdlib is packed by `wasmtime wizer` with the same
  # init function (wasi_vfs_pack_fs) as `wasi-vfs pack`. lcms/openjpeg/raqm not included (no ImageCms, JPEG 2000, complex text layout).
  sci=${1:-} # "sci": the same build plus NumPy (see the numpy block below), output python3-sci.wasm
  py=$WORK/py; mkdir -p "$py"; C20=$py/wasi-sdk-20.0; S20=$C20/share/wasi-sysroot; X=$WASI_SDK
  [ -d "$C20" ] || curl -fsSL --retry 3 https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-20/wasi-sdk-20.0-linux.tar.gz | tar -xz -C "$py"
  [ -f "$py/vfs/libwasi_vfs.a" ] || { curl -fsSL --retry 3 -o "$py/l.zip" https://github.com/kateinoigakukun/wasi-vfs/releases/download/v$WASIVFS/libwasi_vfs-wasm32-unknown-unknown.zip &&
    mkdir -p "$py/vfs" && unzip -q -o "$py/l.zip" -d "$py/vfs"; }
  [ -x "$py/wasmtime/wasmtime" ] || { mkdir -p "$py/wasmtime" && curl -fsSL --retry 3 https://github.com/bytecodealliance/wasmtime/releases/download/v$WASMTIME/wasmtime-v$WASMTIME-x86_64-linux.tar.xz | tar -xJ -C "$py/wasmtime" --strip-components=1; }
  [ -x "$py/binaryen/bin/wasm-opt" ] && "$py/binaryen/bin/wasm-opt" --version | grep -q "version $BINARYEN" || { rm -rf "$py/binaryen"; mkdir -p "$py/binaryen" && curl -fsSL --retry 3 https://github.com/WebAssembly/binaryen/releases/download/version_$BINARYEN/binaryen-version_$BINARYEN-x86_64-linux.tar.gz | tar -xz -C "$py/binaryen" --strip-components=1; }
  [ -d "$py/lp" ] || { mkdir -p "$py/lp" && curl -fsSL --retry 3 "https://github.com/vmware-labs/webassembly-language-runtimes/releases/download/$PYWLR/libpython-3.12.0-wasi-sdk-20.0.tar.gz" | tar -xz -C "$py/lp"; }
  [ -d "$py/pillow" ] || { curl -fsSL --retry 3 -o "$OUT/src-pillow-$PILLOW.tar.gz" "$PILLOW_URL" && echo "$PILLOW_SHA  $OUT/src-pillow-$PILLOW.tar.gz" | sha256sum -c - &&
    mkdir -p "$py/pillow" && tar -xzf "$OUT/src-pillow-$PILLOW.tar.gz" -C "$py/pillow" --strip-components=1; }
  jp=$py/jpeg; pre=$py/pre
  xc="$X/bin/clang --target=wasm32-wasi --sysroot=$S20 -Wno-deprecated" # clang 33 over the wasi-sdk 20 sysroot
  if [ ! -f "$jp/lib/libjpeg.a" ]; then # libjpeg-turbo with wasi-sdk 20, the library only (its tools and examples use setjmp)
    [ -d "$WORK/libjpeg" ] || { mkdir -p "$WORK/libjpeg" && curl -fsSL --retry 3 https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/$JPEG/libjpeg-turbo-$JPEG.tar.gz | tar -xz -C "$WORK/libjpeg" --strip-components=1; }
    CMAKE_POLICY_VERSION_MINIMUM=3.5 cmake -S "$WORK/libjpeg" -B "$py/jpeg-b" -G Ninja -DCMAKE_TOOLCHAIN_FILE="$C20/share/cmake/wasi-sdk.cmake" -DWASI_SDK_PREFIX="$C20" \
      -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_BUILD_TYPE=Release -DENABLE_SHARED=OFF -DWITH_SIMD=OFF -DWITH_TURBOJPEG=OFF -DWITH_TOOLS=OFF -DWITH_TESTS=OFF >/dev/null
    cmake --build "$py/jpeg-b" -j"$J" --target jpeg-static
    mkdir -p "$jp/lib" "$jp/include" && cp "$py/jpeg-b/libjpeg.a" "$jp/lib/" &&
      cp "$WORK/libjpeg/jpeglib.h" "$WORK/libjpeg/jmorecfg.h" "$WORK/libjpeg/jerror.h" "$py/jpeg-b/jconfig.h" "$jp/include/"
  fi
  z=$py/zinc # zlib headers only: libpython has zlib inside
  [ -f "$z/zlib.h" ] || { mkdir -p "$z" && curl -fsSL --retry 3 https://github.com/madler/zlib/releases/download/v$ZLIB/zlib-$ZLIB.tar.gz | tar -xz -C "$z" --strip-components=1; }
  pycm() { # source dir, build dir, cmake options: a static library by clang 33 over the wasi-sdk 20 sysroot, installed in $pre
    src=$1 bld=$2; shift 2
    CMAKE_POLICY_VERSION_MINIMUM=3.5 cmake -S "$src" -B "$bld" -G Ninja -DCMAKE_TOOLCHAIN_FILE="$X/share/cmake/wasi-sdk.cmake" -DWASI_SDK_PREFIX="$X" \
      -DCMAKE_SYSROOT="$S20" -DCMAKE_C_FLAGS="-Wno-deprecated -I$here/python/shim $SJLJ" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
      -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_INSTALL_PREFIX="$pre" -DCMAKE_INSTALL_LIBDIR=lib "$@" >"$bld.log" 2>&1 || { tail -30 "$bld.log"; exit 1; }
    cmake --build "$bld" -j"$J" >>"$bld.log" 2>&1 || { grep -n "error" "$bld.log" | head -30; exit 1; }
    cmake --install "$bld" >/dev/null
  }
  if [ ! -f "$pre/lib/libfreetype.a" ]; then dl "https://download.savannah.gnu.org/releases/freetype/freetype-$FREETYPE.tar.xz" freetype
    pycm "$WORK/freetype" "$py/ft-b" -DFT_DISABLE_ZLIB=ON -DFT_DISABLE_BZIP2=ON -DFT_DISABLE_PNG=ON -DFT_DISABLE_HARFBUZZ=ON -DFT_DISABLE_BROTLI=ON; fi
  if [ ! -f "$pre/lib/libwebp.a" ]; then dl "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-$WEBP.tar.gz" libwebp
    pycm "$WORK/libwebp" "$py/webp-b" -DWEBP_ENABLE_SIMD=OFF -DWEBP_USE_THREAD=OFF -DWEBP_BUILD_ANIM_UTILS=OFF -DWEBP_BUILD_CWEBP=OFF -DWEBP_BUILD_DWEBP=OFF \
      -DWEBP_BUILD_GIF2WEBP=OFF -DWEBP_BUILD_IMG2WEBP=OFF -DWEBP_BUILD_VWEBP=OFF -DWEBP_BUILD_WEBPINFO=OFF -DWEBP_BUILD_WEBPMUX=OFF -DWEBP_BUILD_EXTRAS=OFF -DWEBP_BUILD_LIBWEBPMUX=ON; fi
  if [ ! -f "$pre/lib/libtiff.a" ]; then dl "https://download.osgeo.org/libtiff/tiff-$TIFF.tar.xz" libtiff # zlib (deflate) and JPEG compression
    pycm "$WORK/libtiff" "$py/tiff-b" -Dtiff-tools=OFF -Dtiff-tests=OFF -Dtiff-contrib=OFF -Dtiff-docs=OFF -Dtiff-cxx=OFF -Dtiff-opengl=OFF \
      -Dzlib=ON -DZLIB_INCLUDE_DIR="$z" -DZLIB_LIBRARY="$py/lp/lib/wasm32-wasi/libpython3.12.a" -Djpeg=ON -DJPEG_INCLUDE_DIR="$jp/include" -DJPEG_LIBRARY="$jp/lib/libjpeg.a" \
      -Dold-jpeg=OFF -Djpeg12=OFF -Dpixarlog=OFF -Dlzma=OFF -Dzstd=OFF -Dwebp=OFF -Djbig=OFF -Dlerc=OFF -Dlibdeflate=OFF -Dmmap=OFF; fi
  s=$py/pillow/src; o=$py/obj; rm -rf "$o"; mkdir -p "$o"; n=0
  python3 "$here/python/fix_meth.py" "$s" # one-parameter methods called with two: a trap in wasm (Image.getextrema, split, WEBP open)
  for f in "$s"/_imaging.c "$s"/decode.c "$s"/encode.c "$s"/map.c "$s"/display.c "$s"/outline.c "$s"/path.c "$s"/libImaging/*.c "$s"/_imagingmath.c "$s"/_imagingmorph.c "$s"/_imagingft.c "$s"/_webp.c; do
    ex=; case $f in */_webp.c) ex="-DImagingSectionEnter=webp_SectionEnter -DImagingSectionLeave=webp_SectionLeave" ;; esac # its own copy (one .so upstream)
    $xc -O2 -w $SJLJ $ex -I"$here/python/shim" -I"$py/lp/include/python3.12" -I"$jp/include" -I"$pre/include" -I"$pre/include/freetype2" -I"$z" -I"$s" -I"$s/libImaging" \
      -DHAVE_LIBJPEG -DHAVE_LIBZ -DHAVE_LIBTIFF -DPILLOW_VERSION="\"$PILLOW\"" -c "$f" -o "$o/$(basename "$(dirname "$f")")_$(basename "$f" .c).o" &
    n=$((n + 1)); [ $((n % J)) -eq 0 ] && wait
  done; wait
  for f in "$s"/_imaging.c "$s"/decode.c "$s"/libImaging/*.c "$s"/_imagingmath.c "$s"/_imagingmorph.c "$s"/_imagingft.c "$s"/_webp.c; do
    [ -f "$o/$(basename "$(dirname "$f")")_$(basename "$f" .c).o" ] || { echo "python3: $f did not compile"; exit 1; }; done
  # item PY-EDIT: _lzma = CPython 3.12.0's own Modules/_lzmamodule.c (PSF-2.0) over liblzma 5.8.1 (0BSD) built for this sysroot; readline = python/readline.c (InkShell, MIT)
  [ -f "$py/xzl/lib/liblzma.a" ] || { dl "https://github.com/tukaani-project/xz/releases/download/v$XZ/xz-$XZ.tar.gz" xzpy
    (cd "$WORK/xzpy" && CC="$xc" AR="$AR" RANLIB="$RANLIB" CFLAGS="-O2" ./configure --host=$T --prefix="$py/xzl" --disable-shared --enable-static --disable-threads --disable-nls --disable-xz \
      --disable-xzdec --disable-lzmadec --disable-lzmainfo --disable-scripts --disable-doc --disable-sandbox --disable-dependency-tracking 2>&1 | tail -5 &&
      make -j"$J" -C src/liblzma && make -C src/liblzma install >/dev/null); }
  [ -f "$py/cp/Python-3.12.0/Lib/rlcompleter.py" ] || { mkdir -p "$py/cp" && curl -fsSL --retry 3 -o "$py/cp/Python-3.12.0.tgz" https://www.python.org/ftp/python/3.12.0/Python-3.12.0.tgz &&
    echo "$PYSRC_SHA  $py/cp/Python-3.12.0.tgz" | sha256sum -c - && tar -xzf "$py/cp/Python-3.12.0.tgz" -C "$py/cp" Python-3.12.0/Modules/_lzmamodule.c Python-3.12.0/Modules/clinic/_lzmamodule.c.h Python-3.12.0/Include/internal/pycore_blocks_output_buffer.h Python-3.12.0/Lib/rlcompleter.py; }
  pc=$py/cp/Python-3.12.0
  $xc -O2 -w -I"$py/lp/include/python3.12" -I"$py/xzl/include" -I"$pc/Include/internal" -I"$pc/Modules" -c "$pc/Modules/_lzmamodule.c" -o "$o/lzma_mod.o"
  $xc -O2 -w -I"$py/lp/include/python3.12" -c "$here/python/readline.c" -o "$o/readline_mod.o"
  nobj= nlib= ld=$xc
  if [ -n "$sci" ]; then # NumPy 1.26.4: meson cross build (wasi-sdk clang, no BLAS/LAPACK: numpy's lapack_lite, no threads, no SIMD dispatch); only the
    # object files are used: WASI has no dlopen, so the C modules are linked in as built-in modules (python/main.c, -DINK_NUMPY)
    nb=$py/np; nsrc=$nb/src; nbld=$nb/bld
    if [ ! -d "$nsrc" ]; then mkdir -p "$nsrc" && curl -fsSL --retry 3 -o "$OUT/src-numpy-$NUMPY.tar.gz" "https://files.pythonhosted.org/packages/source/n/numpy/numpy-$NUMPY.tar.gz" &&
      echo "$NUMPY_SHA  $OUT/src-numpy-$NUMPY.tar.gz" | sha256sum -c - && tar -xzf "$OUT/src-numpy-$NUMPY.tar.gz" -C "$nsrc" --strip-components=1 &&
      patch -d "$nsrc" -p1 < "$here/patches/numpy/wasi.patch"; fi
    if [ ! -x "$nb/venv/bin/python3" ]; then python3 -m venv "$nb/venv" && "$nb/venv/bin/pip" install -q "cython==$CYTHON"; fi
    cat > "$nb/cross.ini" <<EOF2
[binaries]
c = ['$X/bin/clang', '--target=wasm32-wasi', '--sysroot=$S20']
cpp = ['$X/bin/clang++', '--target=wasm32-wasi', '--sysroot=$S20']
ar = '$X/bin/llvm-ar'
ranlib = '$X/bin/llvm-ranlib'
strip = '$X/bin/llvm-strip'
python = '$here/python/numpy-fakepy.py'
exe_wrapper = ['$py/wasmtime/wasmtime', 'run', '-W', 'exceptions=y']
[built-in options]
c_args = ['-I$here/python/shim', '-mllvm', '-wasm-enable-sjlj', '-mllvm', '-wasm-use-legacy-eh=false', '-Wno-deprecated', '-O2', '-D_WASI_EMULATED_SIGNAL', '-D_WASI_EMULATED_PROCESS_CLOCKS', '-D_WASI_EMULATED_MMAN', '-D_WASI_EMULATED_GETPID']
cpp_args = ['-I$here/python/shim', '-mllvm', '-wasm-enable-sjlj', '-mllvm', '-wasm-use-legacy-eh=false', '-Wno-deprecated', '-O2', '-fno-exceptions', '-D_WASI_EMULATED_SIGNAL', '-D_WASI_EMULATED_PROCESS_CLOCKS', '-D_WASI_EMULATED_MMAN', '-D_WASI_EMULATED_GETPID']
[host_machine]
system = 'wasi'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
[properties]
needs_exe_wrapper = true
longdouble_format = 'IEEE_QUAD_LE'
EOF2
    rm -rf "$nbld"
    INK_PY_REAL="$nb/venv/bin/python3" INK_PY_INC="$py/lp/include/python3.12" PATH="$nb/venv/bin:$PATH" \
      python3 "$nsrc/vendored-meson/meson/meson.py" setup "$nbld" "$nsrc" --cross-file "$nb/cross.ini" --buildtype=release -Dallow-noblas=true -Dblas=none -Dlapack=none \
      -Ddisable-svml=true -Dcpu-baseline=none -Dcpu-dispatch=none -Ddisable-threading=true >"$nb/setup.log" 2>&1 || { tail -40 "$nb/setup.log"; exit 1; }
    # the shared-module links fail by design (wasm-ld -shared): -k 0 builds every object and static library, then the check below
    (cd "$nbld" && INK_PY_REAL="$nb/venv/bin/python3" INK_PY_INC="$py/lp/include/python3.12" PATH="$nb/venv/bin:$PATH" ninja -k 0 -j"$J" >"$nb/ninja.log" 2>&1) || true
    grep -E "error:|Error " "$nb/ninja.log" | grep -v "wasm-ld: error: unknown argument\|linker command failed" | head -20 || true
    # RandomState (mtrand) compiles distributions.c again with RAND_INT_TYPE = long (32 bit here), beside libnpyrandom's int64 copy: rename its
    # global symbols (ink32_ prefix) so the two copies do not meet in the one static link
    (cd "$nbld" && mp=numpy/random/mtrand.so.p; rm -f mt_rename.h
      for t in $mp/src_distributions_distributions.c.o $mp/src_legacy_legacy-distributions.c.o; do
        "$X/bin/llvm-nm" --defined-only --extern-only "$t" | awk '{print "#define " $3 " ink32_" $3}' >> mt_rename.h; done
      for t in $mp/meson-generated_numpy_random_mtrand.pyx.c.o $mp/src_distributions_distributions.c.o $mp/src_legacy_legacy-distributions.c.o; do
        c=$(ninja -t commands "$t" | tail -1); eval "$c -include $PWD/mt_rename.h" || exit 1; done) || { echo "python3-sci: mtrand rename failed"; exit 1; }
    for d in numpy/core/_multiarray_umath numpy/linalg/_umath_linalg numpy/fft/_pocketfft_internal numpy/random/_bounded_integers numpy/random/_common numpy/random/_generator \
      numpy/random/_mt19937 numpy/random/_pcg64 numpy/random/_philox numpy/random/_sfc64 numpy/random/bit_generator numpy/random/mtrand; do
      ls "$nbld/$d.so.p/"*.o >/dev/null 2>&1 || { echo "python3-sci: no objects for $d"; tail -30 "$nb/ninja.log"; exit 1; }
      nobj="$nobj $(ls "$nbld/$d.so.p/"*.o)"; done
    nlib="$nbld/numpy/random/libnpyrandom.a $nbld/numpy/core/libnpymath.a $nbld/numpy/core/lib_multiarray_umath_mtargets.a"
    for f in $nlib; do [ -f "$f" ] || { echo "python3-sci: $f missing"; tail -30 "$nb/ninja.log"; exit 1; }; done
    ld="$X/bin/clang++ --target=wasm32-wasi --sysroot=$S20 -Wno-deprecated -Wl,--allow-multiple-definition" # numpy has C++ (sort, linalg, text reading): libc++ over the wasi-sdk 20 sysroot; rint/rintf are in both libwasi_vfs and libc (the same function)
    $xc -O2 -DINK_NUMPY -I"$py/lp/include/python3.12" -c "$here/python/main.c" -o "$o/main.o"
  else
    $xc -O2 -I"$py/lp/include/python3.12" -c "$here/python/main.c" -o "$o/main.o"
  fi
  $ld -o "$py/python.wasm" "$o"/*.o $nobj $nlib "$pre/lib/libtiff.a" "$pre/lib/libwebpmux.a" "$pre/lib/libwebpdemux.a" "$pre/lib/libwebp.a" "$pre/lib/libsharpyuv.a" \
    "$pre/lib/libfreetype.a" "$jp/lib/libjpeg.a" "$py/xzl/lib/liblzma.a" -L"$py/lp/lib/wasm32-wasi" -lpython3.12 -L"$py/vfs" -lwasi_vfs "$X/share/wasi-sysroot/lib/wasm32-wasi/libsetjmp.a" \
    -Wl,-z,stack-size=524288 -Wl,--stack-first -Wl,--initial-memory=10485760 -lwasi-emulated-getpid -lwasi-emulated-signal -lwasi-emulated-process-clocks ${sci:+-lc-printscan-long-double}
  r=$py/root; rm -rf "$r"; d=$r/usr/local/lib/python3.12; mkdir -p "$d" # the tree VMware packs (stdlib zip, os.py landmark) + PIL
  cp -r "$py/lp/usr/local/lib/." "$r/usr/local/lib/"; mkdir -p "$d/site-packages"; cp -r "$s/PIL" "$d/site-packages/"; rm -f "$d/site-packages/PIL/"*.pyi
  cp "$pc/Lib/rlcompleter.py" "$d/site-packages/" # the stdlib zip of libpython lacks it; the REPL's Tab completion and history (site.py) need it (item PY-EDIT)
  if python3 -c 'import sys; sys.exit(sys.version_info[:2] != (3, 12))' 2>/dev/null; then # the packed tree is read-only: ship the bytecode
    python3 -m compileall -q --invalidation-mode unchecked-hash "$d/site-packages/PIL" "$d/site-packages/rlcompleter.py"; fi
  if [ -n "$sci" ]; then # NumPy's Python package (no tests, f2py, distutils, stubs, C sources); bytecode only (sourceless .pyc) when the host is CPython 3.12
    tar --exclude=tests --exclude='*.pyi' --exclude='*.c' --exclude='*.h' --exclude='*.cpp' --exclude='*.src' --exclude='*.in' --exclude='*.pyx' --exclude='*.pxd' --exclude='*.pxi' \
      --exclude='*.so' --exclude=meson.build --exclude=f2py --exclude=distutils --exclude=doc --exclude=_pyinstaller --exclude=array_api --exclude=_examples --exclude=include \
      --exclude=code_generators --exclude=src --exclude=conftest.py --exclude=setup.py --exclude=py.typed --exclude=_build_utils -C "$nsrc" -cf - numpy | tar -C "$d/site-packages" -xf -
    cp "$nbld/numpy/__config__.py" "$nsrc/LICENSE.txt" "$nsrc/LICENSES_bundled.txt" "$d/site-packages/numpy/"
    if python3 -c 'import sys; sys.exit(sys.version_info[:2] != (3, 12))' 2>/dev/null; then
      python3 -m compileall -q -b --invalidation-mode unchecked-hash "$d/site-packages/numpy" && find "$d/site-packages/numpy" -name '*.py' -delete; fi
  fi
  # = wasi-vfs pack (GUEST::HOST there, HOST::GUEST here), with wasm exceptions allowed
  "$py/wasmtime/wasmtime" wizer -S cli=y -W exceptions=y --preload inksoc="$here/python/inksoc-stub.wat" --dir "$r/usr::/usr" --env __WASI_VFS_PACKING=1 -f wasi_vfs_pack_fs -o "$py/packed.wasm" "$py/python.wasm"
  "$py/binaryen/bin/wasm-opt" -O2 --enable-bulk-memory --enable-sign-ext --enable-mutable-globals --enable-nontrapping-float-to-int --enable-reference-types \
    --enable-multivalue --enable-exception-handling -o "$OUT/python3${sci:+-sci}.wasm" "$py/packed.wasm" # libpython is built -O0 for this step, as VMware does
}

b_python3() { # PY-FAST2: python3 = CPython 3.13.9 (PSF-2.0) built here from python.org's source by its own Tools/wasm/wasi.py with wasi-sdk 33 at
  # -O3 (VMware's libpython 3.12.0, b_python3_312, is built -O0: 3.4-3.7x slower). Built in: zlib 1.3.1 (zlib license), liblzma 5.8.1 (0BSD),
  # bzip2 1.0.8 (bzip2 license), SQLite 3.47.2 (public domain, with the SQLITE-SAFARI fchmod fix), expat/libmpdec/HACL (inside CPython),
  # Pillow 11.3.0 as in b_python3_312 (libjpeg-turbo, FreeType, libwebp, libtiff) and readline (python/readline.c). The stdlib (no tests,
  # idlelib, tkinter, turtledemo, ensurepip) is sourceless bytecode (host CPython 3.13) packed by `wasmtime wizer` (wasi-vfs).
  py=$WORK/py13; mkdir -p "$py"; X=$WASI_SDK; pre=$py/pre; mkdir -p "$pre/lib" "$pre/include"
  xc="$X/bin/clang --target=wasm32-wasip1 --sysroot=$X/share/wasi-sysroot -Wno-deprecated"
  [ -f "$py/vfs/libwasi_vfs.a" ] || { curl -fsSL --retry 3 -o "$py/l.zip" https://github.com/kateinoigakukun/wasi-vfs/releases/download/v$WASIVFS/libwasi_vfs-wasm32-unknown-unknown.zip &&
    mkdir -p "$py/vfs" && unzip -q -o "$py/l.zip" -d "$py/vfs"; }
  [ -x "$py/wasmtime/wasmtime" ] || { mkdir -p "$py/wasmtime" && curl -fsSL --retry 3 https://github.com/bytecodealliance/wasmtime/releases/download/v$WASMTIME/wasmtime-v$WASMTIME-x86_64-linux.tar.xz | tar -xJ -C "$py/wasmtime" --strip-components=1; }
  [ -x "$py/binaryen/bin/wasm-opt" ] || { mkdir -p "$py/binaryen" && curl -fsSL --retry 3 https://github.com/WebAssembly/binaryen/releases/download/version_$BINARYEN/binaryen-version_$BINARYEN-x86_64-linux.tar.gz | tar -xz -C "$py/binaryen" --strip-components=1; }
  # libraries CPython's configure looks for (static, this sysroot)
  if [ ! -f "$pre/lib/libz.a" ]; then mkdir -p "$py/z" && curl -fsSL --retry 3 https://github.com/madler/zlib/releases/download/v$ZLIB/zlib-$ZLIB.tar.gz | tar -xz -C "$py/z" --strip-components=1
    (cd "$py/z" && CC="$xc" AR="$AR" RANLIB="$RANLIB" CFLAGS=-O2 ./configure --static --prefix="$pre" >/dev/null && make -j"$J" libz.a >/dev/null && make install >/dev/null); fi
  if [ ! -f "$pre/lib/liblzma.a" ]; then dl "https://github.com/tukaani-project/xz/releases/download/v$XZ/xz-$XZ.tar.gz" xzpy13
    (cd "$WORK/xzpy13" && CC="$xc" AR="$AR" RANLIB="$RANLIB" CFLAGS="-O2" ./configure --host=$T --prefix="$pre" --disable-shared --enable-static --disable-threads --disable-nls --disable-xz \
      --disable-xzdec --disable-lzmadec --disable-lzmainfo --disable-scripts --disable-doc --disable-sandbox --disable-dependency-tracking >/dev/null && make -j"$J" -C src/liblzma >/dev/null && make -C src/liblzma install >/dev/null); fi
  if [ ! -f "$pre/lib/libbz2.a" ]; then mkdir -p "$py/bz" && curl -fsSL --retry 3 https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz | tar -xz -C "$py/bz" --strip-components=1
    (cd "$py/bz" && for f in blocksort huffman crctable randtable compress decompress bzlib; do $xc -O2 -c $f.c -o $f.o || exit 1; done &&
      $AR rcs "$pre/lib/libbz2.a" blocksort.o huffman.o crctable.o randtable.o compress.o decompress.o bzlib.o && cp bzlib.h "$pre/include/"); fi
  if [ ! -f "$pre/lib/libsqlite3.a" ]; then [ -f "$WORK/sqlite/sqlite3.c" ] || b_sqlite3 # the amalgamation, patched by b_sqlite3 (fchmod)
    grep -q 'if( aSyscall\[14\].pCurrent ) osFchmod(fd, m);' "$WORK/sqlite/sqlite3.c" || { echo 'python3: sqlite3.c without the fchmod fix'; exit 1; }
    $xc -O2 -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION -DSQLITE_OMIT_WAL -DSQLITE_ENABLE_MATH_FUNCTIONS -DSQLITE_ENABLE_FTS5 -c "$WORK/sqlite/sqlite3.c" -o "$py/sq.o" &&
      $AR rcs "$pre/lib/libsqlite3.a" "$py/sq.o" && cp "$WORK/sqlite/sqlite3.h" "$pre/include/"; fi
  P=$py/Python-$PY13; B=$P/cross-build/wasm32-wasip1
  if [ ! -f "$B/libpython3.13.a" ]; then
    [ -d "$P" ] || { curl -fsSL --retry 3 -o "$OUT/src-Python-$PY13.tgz" "https://www.python.org/ftp/python/$PY13/Python-$PY13.tgz" && echo "$PY13_SHA  $OUT/src-Python-$PY13.tgz" | sha256sum -c - &&
      tar -xzf "$OUT/src-Python-$PY13.tgz" -C "$py"; }
    (cd "$P" && unset CC CXX AR RANLIB NM STRIP && export WASI_SDK_PATH="$X" PATH="$py/wasmtime:$PATH" && python3 Tools/wasm/wasi.py configure-build-python -- --config-cache >"$py/b1.log" 2>&1 &&
      python3 Tools/wasm/wasi.py make-build-python >>"$py/b1.log" 2>&1 || { tail -30 "$py/b1.log"; exit 1; }
      ZLIB_CFLAGS="-I$pre/include" ZLIB_LIBS="-L$pre/lib -lz" LIBLZMA_CFLAGS="-I$pre/include" LIBLZMA_LIBS="-L$pre/lib -llzma" BZIP2_CFLAGS="-I$pre/include" BZIP2_LIBS="-L$pre/lib -lbz2" \
        LIBSQLITE3_CFLAGS="-I$pre/include" LIBSQLITE3_LIBS="-L$pre/lib -lsqlite3" python3 Tools/wasm/wasi.py configure-host >"$py/b2.log" 2>&1 &&
      python3 Tools/wasm/wasi.py make-host >>"$py/b2.log" 2>&1 || { tail -40 "$py/b2.log"; exit 1; })
    for m in ZLIB _LZMA _BZ2 _SQLITE3; do grep -q "^MODULE_${m}_STATE=yes" "$B/Makefile" || { echo "python3: module $m not built"; exit 1; }; done
  fi
  I="-I$P/Include -I$B -I$P/Include/internal"
  # Pillow and its libraries for this sysroot (as in b_python3_312)
  jp=$py/jpeg
  if [ ! -f "$jp/lib/libjpeg.a" ]; then
    [ -d "$WORK/libjpeg" ] || { mkdir -p "$WORK/libjpeg" && curl -fsSL --retry 3 https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/$JPEG/libjpeg-turbo-$JPEG.tar.gz | tar -xz -C "$WORK/libjpeg" --strip-components=1; }
    CMAKE_POLICY_VERSION_MINIMUM=3.5 cmake -S "$WORK/libjpeg" -B "$py/jpeg-b" -G Ninja -DCMAKE_TOOLCHAIN_FILE="$X/share/cmake/wasi-sdk.cmake" -DWASI_SDK_PREFIX="$X" \
      -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_BUILD_TYPE=Release -DENABLE_SHARED=OFF -DWITH_SIMD=OFF -DWITH_TURBOJPEG=OFF -DWITH_TOOLS=OFF -DWITH_TESTS=OFF >/dev/null
    cmake --build "$py/jpeg-b" -j"$J" --target jpeg-static
    mkdir -p "$jp/lib" "$jp/include" && cp "$py/jpeg-b/libjpeg.a" "$jp/lib/" &&
      cp "$WORK/libjpeg/jpeglib.h" "$WORK/libjpeg/jmorecfg.h" "$WORK/libjpeg/jerror.h" "$py/jpeg-b/jconfig.h" "$jp/include/"
  fi
  pycm13() { src=$1 bld=$2; shift 2
    CMAKE_POLICY_VERSION_MINIMUM=3.5 cmake -S "$src" -B "$bld" -G Ninja -DCMAKE_TOOLCHAIN_FILE="$X/share/cmake/wasi-sdk.cmake" -DWASI_SDK_PREFIX="$X" \
      -DCMAKE_C_FLAGS="-Wno-deprecated -I$here/python/shim $SJLJ" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
      -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_INSTALL_PREFIX="$pre" -DCMAKE_INSTALL_LIBDIR=lib "$@" >"$bld.log" 2>&1 || { tail -30 "$bld.log"; exit 1; }
    cmake --build "$bld" -j"$J" >>"$bld.log" 2>&1 || { grep -n "error" "$bld.log" | head -30; exit 1; }
    cmake --install "$bld" >/dev/null; }
  if [ ! -f "$pre/lib/libfreetype.a" ]; then dl "https://download.savannah.gnu.org/releases/freetype/freetype-$FREETYPE.tar.xz" freetype
    pycm13 "$WORK/freetype" "$py/ft-b" -DFT_DISABLE_ZLIB=ON -DFT_DISABLE_BZIP2=ON -DFT_DISABLE_PNG=ON -DFT_DISABLE_HARFBUZZ=ON -DFT_DISABLE_BROTLI=ON; fi
  if [ ! -f "$pre/lib/libwebp.a" ]; then dl "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-$WEBP.tar.gz" libwebp
    pycm13 "$WORK/libwebp" "$py/webp-b" -DWEBP_ENABLE_SIMD=OFF -DWEBP_USE_THREAD=OFF -DWEBP_BUILD_ANIM_UTILS=OFF -DWEBP_BUILD_CWEBP=OFF -DWEBP_BUILD_DWEBP=OFF \
      -DWEBP_BUILD_GIF2WEBP=OFF -DWEBP_BUILD_IMG2WEBP=OFF -DWEBP_BUILD_VWEBP=OFF -DWEBP_BUILD_WEBPINFO=OFF -DWEBP_BUILD_WEBPMUX=OFF -DWEBP_BUILD_EXTRAS=OFF -DWEBP_BUILD_LIBWEBPMUX=ON; fi
  if [ ! -f "$pre/lib/libtiff.a" ]; then dl "https://download.osgeo.org/libtiff/tiff-$TIFF.tar.xz" libtiff
    pycm13 "$WORK/libtiff" "$py/tiff-b" -Dtiff-tools=OFF -Dtiff-tests=OFF -Dtiff-contrib=OFF -Dtiff-docs=OFF -Dtiff-cxx=OFF -Dtiff-opengl=OFF \
      -Dzlib=ON -DZLIB_INCLUDE_DIR="$pre/include" -DZLIB_LIBRARY="$pre/lib/libz.a" -Djpeg=ON -DJPEG_INCLUDE_DIR="$jp/include" -DJPEG_LIBRARY="$jp/lib/libjpeg.a" \
      -Dold-jpeg=OFF -Djpeg12=OFF -Dpixarlog=OFF -Dlzma=OFF -Dzstd=OFF -Dwebp=OFF -Djbig=OFF -Dlerc=OFF -Dlibdeflate=OFF -Dmmap=OFF; fi
  [ -d "$py/pillow" ] || { curl -fsSL --retry 3 -o "$OUT/src-pillow-$PILLOW.tar.gz" "$PILLOW_URL" && echo "$PILLOW_SHA  $OUT/src-pillow-$PILLOW.tar.gz" | sha256sum -c - &&
    mkdir -p "$py/pillow" && tar -xzf "$OUT/src-pillow-$PILLOW.tar.gz" -C "$py/pillow" --strip-components=1; }
  s=$py/pillow/src; o=$py/obj; rm -rf "$o"; mkdir -p "$o"; n=0
  python3 "$here/python/fix_meth.py" "$s"
  for f in "$s"/_imaging.c "$s"/decode.c "$s"/encode.c "$s"/map.c "$s"/display.c "$s"/outline.c "$s"/path.c "$s"/libImaging/*.c "$s"/_imagingmath.c "$s"/_imagingmorph.c "$s"/_imagingft.c "$s"/_webp.c; do
    ex=; case $f in */_webp.c) ex="-DImagingSectionEnter=webp_SectionEnter -DImagingSectionLeave=webp_SectionLeave" ;; esac
    $xc -O2 -w $SJLJ $ex -I"$here/python/shim" $I -I"$jp/include" -I"$pre/include" -I"$pre/include/freetype2" -I"$s" -I"$s/libImaging" \
      -DHAVE_LIBJPEG -DHAVE_LIBZ -DHAVE_LIBTIFF -DPILLOW_VERSION="\"$PILLOW\"" -c "$f" -o "$o/$(basename "$(dirname "$f")")_$(basename "$f" .c).o" &
    n=$((n + 1)); [ $((n % J)) -eq 0 ] && wait
  done; wait
  for f in "$s"/_imaging.c "$s"/decode.c "$s"/libImaging/*.c "$s"/_imagingmath.c "$s"/_imagingmorph.c "$s"/_imagingft.c "$s"/_webp.c; do
    [ -f "$o/$(basename "$(dirname "$f")")_$(basename "$f" .c).o" ] || { echo "python3: $f did not compile"; exit 1; }; done
  $xc -O2 -DINK_LZMA_BUILTIN $I -c "$here/python/main.c" -o "$o/main.o"
  $xc -O2 -w $I -c "$here/python/readline.c" -o "$o/readline_mod.o"
  $xc -o "$py/python.wasm" "$o"/*.o "$pre/lib/libtiff.a" "$pre/lib/libwebpmux.a" "$pre/lib/libwebpdemux.a" "$pre/lib/libwebp.a" "$pre/lib/libsharpyuv.a" "$pre/lib/libfreetype.a" \
    "$jp/lib/libjpeg.a" "$B/libpython3.13.a" "$B/Modules/_decimal/libmpdec/libmpdec.a" "$B/Modules/expat/libexpat.a" "$B/Modules/_hacl/libHacl_Hash_SHA2.a" \
    -L"$pre/lib" -lsqlite3 -lbz2 -llzma -lz -L"$py/vfs" -lwasi_vfs -lsetjmp -Wl,-z,stack-size=524288 -Wl,--stack-first -Wl,--initial-memory=10485760 \
    -lwasi-emulated-getpid -lwasi-emulated-signal -lwasi-emulated-process-clocks -ldl
  "$X/bin/llvm-strip" "$py/python.wasm" # libpython is built with -g
  r=$py/root; rm -rf "$r"; d=$r/usr/local/lib/python3.13; mkdir -p "$d/lib-dynload" "$d/site-packages"
  tar -C "$P/Lib" --exclude=test --exclude=idlelib --exclude=tkinter --exclude=turtledemo --exclude=ensurepip --exclude=__pycache__ -cf - . | tar -C "$d" -xf -
  cp "$B"/build/lib.wasi-wasm32-3.13/_sysconfigdata*.py "$d/"; cp -r "$s/PIL" "$d/site-packages/"; rm -f "$d/site-packages/PIL/"*.pyi
  python3 -c 'import sys; sys.exit(sys.version_info[:2] != (3, 13))' || { echo 'python3: the host python3 must be CPython 3.13 (bytecode)'; exit 1; }
  python3 -m compileall -q -b --invalidation-mode unchecked-hash "$d" >/dev/null || true; find "$d" -name '*.py' -delete
  "$py/wasmtime/wasmtime" wizer -S cli=y -W exceptions=y --preload inksoc="$here/python/inksoc-stub.wat" --dir "$r/usr::/usr" --env __WASI_VFS_PACKING=1 -f wasi_vfs_pack_fs -o "$py/packed.wasm" "$py/python.wasm"
  "$py/binaryen/bin/wasm-opt" -O2 --enable-bulk-memory --enable-sign-ext --enable-mutable-globals --enable-nontrapping-float-to-int --enable-reference-types \
    --enable-multivalue --enable-exception-handling -o "$OUT/python3.wasm" "$py/packed.wasm"
}

# item AS1: BSD text tools of the a-Shell project, REUSED as they are (not built here): holzschu/a-Shell-commands, release 0.1
# (https://github.com/holzschu/a-Shell-commands/releases/tag/0.1; its commit of 1/12/2026 was 2e250cc). wasm32-wasi modules made with
# the a-Shell wasi-sdk fork (holzschu/wasi-libc: getcwd/chdir/fchdir/system are imports "ashell_*" of wasi_snapshot_preview1, which
# wasi.js answers). Every file is pinned by sha256; the man pages of the same repository carry the FreeBSD headers (The Regents of the
# University of California, BSD-3-Clause: the advertising clause was rescinded 1999-07-22; cal/ncal: Wolfgang Helbig, BSD-2-Clause;
# morse: Alexey Zelkin, BSD-3-Clause). The source of each is FreeBSD usr.bin/NAME (or usr.bin/cal for ncal, games/NAME).
b_ashell() {
  base=https://github.com/holzschu/a-Shell-commands/releases/download/0.1
  while read -r n sum; do
    curl -fsSL --retry 3 -o "$OUT/$n.wasm" "$base/$n"
    echo "$sum  $OUT/$n.wasm" | sha256sum -c -
    [ "$(head -c 4 "$OUT/$n.wasm" | od -An -tx1 | tr -d ' \n')" = 0061736d ] || { echo "$n: not a wasm module"; exit 1; }
  done <<EOF2
banner 4198131c0f193e7b370c23b2f4c4f05790525d3f9aa443206542fa6b571e1fa5
ncal 7bfc0cbd6c13a774169cea296fe161339d21366ea4f09ab33ee0ba3223662f40
col fcd8ff8b23c80846bc4458c539268fcf7bf2c852966ed99a528c5a5e1cdb8fd9
colrm 9818c7530427de3341b14a42e2e4f5048e493f6b70ed9be4be9a305614c1ad0f
column d6712d85c9f9861533ac8bda97a82f61e94c539e331c2e63fb82570c6c9a23de
jot df312c265d18ba05bd52f49a8def6b34d535f27b447728cd8a3015772407a685
lam fc77b1e0550487667248a40082841b2ff2ff4509382263075e9e7ca8217ada7e
look c0d0b7aa0b39d53daec8cc86853c4a90629eed174e2c32374be0398cd43466ad
morse b850ed5b948c03763de21bdcc793fbfe7d8cb2039469a5955faf3647ab3e8fff
rs 490e97f1cf5f758fa648263f1f406d4e73ef2de4abc505fd4c48ba1375bb3582
EOF2
  for n in banner ncal col colrm column jot lam look morse rs; do curl -fsSL --retry 3 -o "$OUT/man-$n.txt" "https://raw.githubusercontent.com/holzschu/a-Shell-commands/master/man/man$([ $n = banner -o $n = morse ] && echo 6 || echo 1)/$n.$([ $n = banner -o $n = morse ] && echo 6 || echo 1)" || true; done
}

# item AS4: libxml2 and libxslt command-line tools as built by the a-Shell project, REUSED unchanged (same repository and release as
# b_ashell above; sha256 pinned). Upstream: https://gitlab.gnome.org/GNOME/libxml2 (xmllint, xmlcatalog) and https://gitlab.gnome.org/GNOME/libxslt
# (xsltproc, with libexslt); both MIT. They import ashell_getcwd (answered by wasi.js, item AS1). Their man pages go in the release.
b_ashell_xml() {
  base=https://github.com/holzschu/a-Shell-commands/releases/download/0.1
  while read -r n sum; do
    curl -fsSL --retry 3 -o "$OUT/$n.wasm" "$base/$n"
    echo "$sum  $OUT/$n.wasm" | sha256sum -c -
    [ "$(head -c 4 "$OUT/$n.wasm" | od -An -tx1 | tr -d ' \n')" = 0061736d ] || { echo "$n: not a wasm module"; exit 1; }
    curl -fsSL --retry 3 -o "$OUT/man-$n.txt" "https://raw.githubusercontent.com/holzschu/a-Shell-commands/master/man/man1/$n.1" || true
  done <<EOF2
xmllint c6539d0f148ebf1eb13ef9eb9cb935a5673e1edadcc5fe35a79db4e099de7387
xmlcatalog fcffbb465d9adfbcbf92e8ae05e6ac50e804b13cc5ca76f89c5f471de6aa9953
xsltproc fc9eb0ef5f660aaa9da7c4a43a9367bfb827d735c07744ae9e7c5b9d17e73703
EOF2
}

# item AS6b: Graphviz 12.0.0 (`dot -V`: 20240704.0754) as built by the a-Shell project, REUSED unchanged (same repository and release as
# b_ashell above; the archive graphviz.tar.gz is sha256 pinned). Upstream: https://gitlab.com/graphviz/graphviz/-/tree/12.0.0, EPL-1.0
# (LICENSE-graphviz.txt in the release). Plain WASI, except gvpr (ashell_system/getcwd, answered by wasi.js). dot holds every layout
# (neato, twopi, circo, fdp, sfdp, osage, patchwork: picked by argv[0]); gxl2gv is also gv2gxl/dot2gxl/gxl2dot by argv[0]. Left out:
# diffimg (its module does not validate) and the shell script gvmap.sh. dot's text layout (libgd + FreeType) needs font files: without
# them it still draws but prints "Could not find/open font" and exits 1. graphviz-fonts.tgz = the Liberation fonts 2.1.5 (SIL OFL 1.1,
# metric-compatible with Times New Roman, Arial and Courier New; from Alpine's font-liberation package, sha256 pinned) under the names
# dot looks for (TimesNewRoman.ttf, Times.ttf, Arial.ttf, Helvetica.ttf, Courier.ttf, CourierNew.ttf: symbolic links); wasi.js points
# DOTFONTPATH there for these programs.
GV_TOOLS="dot acyclic bcomps ccomps cluster dijkstra edgepaint gc gml2gv graphml2gv gv2gml gvcolor gvgen gvmap gvpack gvpr gxl2gv mm2gv nop prune sccmap tred unflatten"
b_ashell_graphviz() {
  d=$WORK/graphviz; rm -rf "$d"; mkdir -p "$d/x" "$d/f" "$d/fonts"
  curl -fsSL --retry 3 -o "$d/gv.tar.gz" https://github.com/holzschu/a-Shell-commands/releases/download/0.1/graphviz.tar.gz
  echo "2aef8678fe2d4c2f6856223ac8a01123131e8db45956912a1fe39ffed1657ec9  $d/gv.tar.gz" | sha256sum -c -
  tar -xzf "$d/gv.tar.gz" -C "$d/x"
  for n in $GV_TOOLS; do
    cp "$d/x/graphviz_install/bin/$n" "$OUT/$n.wasm"
    [ "$(head -c 4 "$OUT/$n.wasm" | od -An -tx1 | tr -d ' \n')" = 0061736d ] || { echo "$n: not a wasm module"; exit 1; }
    [ -f "$d/x/graphviz_install/man/man1/$n.1" ] && cp "$d/x/graphviz_install/man/man1/$n.1" "$OUT/man-$n.txt"
  done
  for n in neato twopi circo fdp sfdp osage patchwork; do cp "$d/x/graphviz_install/man/man1/$n.1" "$OUT/man-$n.txt" 2>/dev/null || true; done
  curl -fsSL --retry 3 -o "$OUT/LICENSE-graphviz.txt" https://gitlab.com/graphviz/graphviz/-/raw/12.0.0/LICENSE
  echo "cc07bd2bd6ba843a9a2865ed891d5a3b5835a64bab6fa90945403ee53965d46f  $OUT/LICENSE-graphviz.txt" | sha256sum -c -
  curl -fsSL --retry 3 -o "$d/fl.apk" https://dl-cdn.alpinelinux.org/alpine/v3.22/main/x86_64/font-liberation-2.1.5-r2.apk
  echo "1885d07fa033c00cca3a354e7cc65dfc9ddc1c77eef31aa18911cbb908db56ef  $d/fl.apk" | sha256sum -c -
  tar -xzf "$d/fl.apk" -C "$d/f" 2>/dev/null || true # an Alpine package = gzip'd tar segments (signature, control, data)
  for s in Serif Sans Mono; do cp "$d/f/usr/share/fonts/liberation/Liberation$s-Regular.ttf" "$d/fonts/"; done
  curl -fsSL --retry 3 -o "$d/fonts/LICENSE-Liberation-OFL.txt" https://raw.githubusercontent.com/liberationfonts/liberation-fonts/main/LICENSE
  echo "93fed46019c38bbe566b479d22148e2e8a1e85ada614accb0211c37b2c61c19b  $d/fonts/LICENSE-Liberation-OFL.txt" | sha256sum -c -
  (cd "$d/fonts" && ln -s LiberationSerif-Regular.ttf TimesNewRoman.ttf && ln -s LiberationSerif-Regular.ttf Times.ttf &&
    ln -s LiberationSans-Regular.ttf Arial.ttf && ln -s LiberationSans-Regular.ttf Helvetica.ttf &&
    ln -s LiberationMono-Regular.ttf Courier.ttf && ln -s LiberationMono-Regular.ttf CourierNew.ttf &&
    tar --owner=0 --group=0 --numeric-owner --sort=name --mtime=@0 -cf - * | gzip -n -9 > "$OUT/graphviz-fonts.tgz")
}

# item AS3a: Rust/Go/C tools as built by the a-Shell project, REUSED unchanged (same repository and release as b_ashell; sha256 pinned):
# bat 0.26.1 (MIT OR Apache-2.0, https://github.com/sharkdp/bat), sd 1.0.0 (MIT, https://github.com/chmln/sd), numbat 1.24.0 (MIT OR
# Apache-2.0, https://github.com/sharkdp/numbat), age and age-keygen (BSD-3-Clause, https://github.com/FiloSottile/age), minisign 0.11
# (ISC, https://github.com/jedisct1/minisign), json2csv (MIT, https://github.com/jehiah/json2csv). Plain WASI. Man pages where a-Shell has one.
b_ashell_as3a() {
  base=https://github.com/holzschu/a-Shell-commands/releases/download/0.1
  while read -r n f sum; do
    curl -fsSL --retry 3 -o "$OUT/$n.wasm" "$base/$f"
    echo "$sum  $OUT/$n.wasm" | sha256sum -c -
    [ "$(head -c 4 "$OUT/$n.wasm" | od -An -tx1 | tr -d ' \n')" = 0061736d ] || { echo "$n: not a wasm module"; exit 1; }
    curl -fsSL --retry 3 -o "$OUT/man-$n.txt" "https://raw.githubusercontent.com/holzschu/a-Shell-commands/master/man/man1/$n.1" || rm -f "$OUT/man-$n.txt"
  done <<EOF2
bat bat.wasm3 c53f6391c75b4d001f11f877ad8f4c92454aeacfb8536357e3d51fdeb549ff55
sd sd.wasm3 c097d224a834518c5114ddb45923570b908bdd8c7eb8d98e8eadfca48beed3ef
numbat numbat.wasm 26f61d36ecfa6eca84c9d359f8e3951770730b50a9aa927f89dffb53eaa0a304
age age.wasm3 98316d8754acb6c4c72f7cf0baa8c47206779dde945e76da63416705efb806d1
age-keygen age-keygen.wasm3 660d1ea04623a1e56dba55c594dbd349742fff55f2abe9af258649bd31d4a080
minisign minisign 83e113036906af4f28277a98438d9a487b98892dc52155e0a4e658c9d3d2e6ab
json2csv json2csv f1aacfb105c7d69b19b4c7dfcec0ebd2ed14a29588cfecbb0ce35a7b99a6f6cc
EOF2
}

# b_ prefix: functions named zip, unzip... would hide those commands
for t in "$@"; do case $t in 7zz) sevenzip ;; ffmpeg|magick|qpdf) $t ;; sqlite3|jq|lua|zip|unzip|rg|hashsum|coreutils|qjs|sed|find|awk|xz|tar|gzip|bzip2|zstd|bc|file|less|grep|vim|nano|curl|git|make|python3|diffutils|patch|openssl|ashell|ashell_xml|ashell_graphviz|ashell_as3a|gawk|dash) b_$t ;; python3-sci) b_python3_sci ;; *) echo "unknown tool $t"; exit 2 ;; esac; done
ls -l "$OUT"
