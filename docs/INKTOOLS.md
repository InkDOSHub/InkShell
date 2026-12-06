# InkTools: the catalog's tools without Linux (item INKTOOLS1)

InkShell's WebAssembly catalog has real command-line tools: qpdf, ImageMagick and 7-Zip. In the terminal they
run on Linux. **InkTools** runs the same programs directly in the browser, with no kernel and no terminal: a page
gives it files, it returns the files the program made. It opens at once and uses far less memory than the
terminal (no Linux RAM, no swap).

- Demo: <https://hub.inkdos.workers.dev/InkShell/inktools/> (merge or split PDFs, images to PDF or JPG, make or
  extract a .zip, or type a command).
- Nothing is uploaded: everything runs on the device. Offline after the first use (InkShell's service worker).
- Any page, PWA or app that shows web pages (XeOS, a WKWebView or Android WebView app) can use it. The programs are
  WebAssembly run by the web engine (WebKit on iOS), like any web page: no native code, no special permission.

## Use it

```html
<script src="https://hub.inkdos.workers.dev/InkShell/inktools/inktools.js"></script>
<script>
  const r = await InkTools.run('qpdf', ['--empty', '--pages', 'a.pdf', 'b.pdf', '--', 'merged.pdf'],
                               { files: { 'a.pdf': fileA, 'b.pdf': fileB } });
  if (r.code === 0) download(r.files['merged.pdf']);   // a Blob
  else console.log(r.stderr);
</script>
```

`InkTools.run(program, args, { files, stdin, env, onProgress })` returns `{ code, stdout, stderr, files, disk }`:

- `program`: `qpdf`, `magick` (also `convert`, `identify`, `mogrify`) or `7zz` (also `7z`).
- `files`: `{ name: File | Blob | ArrayBuffer | Uint8Array | string }`. Names may have folders (`in/a.pdf`).
  The program sees them in `/` (its working folder); `/tmp` exists.
- `files` in the result: every file the program created or changed, as Blobs (`out/page-1.pdf`, ...).
- `code`: the exit code (0 = ok). `stdout` / `stderr`: what it printed, as text.
- `onProgress(got, total)`: bytes of the program's first download (qpdf 6.6 MB, magick 5.5 MB, 7zz 2.1 MB).
- `onRun(read, total, written)` (INKTOOLS-PROGRESS): while the program works, about every 250 ms: bytes of the given
  files read so far (distinct 1 MB blocks) and bytes it wrote. Good for a progress bar of one big file; a program that
  reads all input before writing (qpdf) reaches 100% read and then shows `written` growing.
- `disk`: true when a big output was written to the browser's private disk (OPFS) instead of memory; `why`: why not (e.g. no OPFS in a private window).

Big files (item INKTOOLS-OPFS): a File or Blob is never copied whole; the program reads it in 1 MB pieces. A file the
program writes moves to one OPFS disk file of the run once it passes 4 MB, and comes back as a Blob made of slices of
that disk file. So the page does not grow with the file size (before: about 7.5 MB of page memory per MB merged,
INKTOOLS-BIG). Output Blobs stay valid while the page is open; `InkTools.clear()` deletes this page's disk files
earlier. Folders of closed pages are deleted by the next run (a Web Lock marks the pages still open). Without OPFS
(e.g. a private window) everything stays in memory as before.

Each run gets its own Worker, ended afterwards: the browser gets all of the memory back (important on iPad).
Programs are downloaded once, checked against their SHA-256 and kept compiled while the page is open.
To host your own copy, copy the `inktools/` folder (scripts + `mods/`) to your site.

## Examples

| Job | Call |
|---|---|
| Merge PDFs | `run('qpdf', ['--empty', '--pages', 'a.pdf', 'b.pdf', '--', 'out.pdf'], ...)` |
| Split a PDF | `run('qpdf', ['in.pdf', '--split-pages', 'page.pdf'], ...)` (page-1.pdf, page-2.pdf...) |
| Page count | `run('qpdf', ['--show-npages', 'in.pdf'], ...)` (stdout) |
| Add a password | `run('qpdf', ['--encrypt', 'user', 'owner', '256', '--', 'in.pdf', 'out.pdf'], ...)` |
| Images to PDF | `run('magick', ['a.jpg', 'b.png', 'out.pdf'], ...)` |
| Resize / convert | `run('magick', ['in.heic', '-resize', '50%', 'out.jpg'], ...)` |
| Zip | `run('7zz', ['a', '-tzip', 'out.zip', 'a.pdf', 'folder'], ...)` |
| Extract | `run('7zz', ['x', '-y', '-oout', 'in.7z'], ...)` |

## Limits

- With OPFS, the file size is bounded by the browser's disk quota, not by memory. The program's own memory still
  counts: what it keeps while working (e.g. ImageMagick decodes a whole image) and a single read or write it asks for.
- Without OPFS (private window), files live in memory: fine for documents and photos, not for GB files.
- One thread; no network inside the programs.
- Not in this first version: ffmpeg (17 MB, LGPL build), python. They work the same way and can be added.

## Licenses

InkTools' own code (`inktools.js`, `inktools-core.js`, `inktools-worker.js`, the demo page) is MIT. The programs
keep theirs: qpdf Apache-2.0, ImageMagick License, 7-Zip LGPL-2.1-or-later + BSD (built without unRAR). All
permissive or LGPL as separate, replaceable files: an app may ship or download them. Sources and build:
InkShell's `wasm-tools` releases, listed in THIRD_PARTY_LICENSES.md.
