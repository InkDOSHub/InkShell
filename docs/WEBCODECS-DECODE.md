# WEBCODECS-DECODE

## Scope and decision

This first stage adds an opt-in WebCodecs route for video-only decode to FFmpeg's null muxer. It does not change the default
FFmpeg path:

```sh
INKVIDEO_DECODE=1 ffmpeg -i input.mp4 -an -f null -
```

`INKVIDEO_DECODE` is unset by default. `INKVIDEO=0` takes precedence and always invokes the real FFmpeg. The route accepts only
one local input, `-an`, `-f null -`, and the inert logging/terminal flags currently handled by the wrapper. It preflights the
input with `inkvideo info` and selects only H.264/HEVC tracks (MP4/MOV sample entries or raw H.264/HEVC). Unsupported codecs,
audio decode, seeking, filters, multiple inputs, and other options fall through to real FFmpeg with the original argument list.

On WebCodecs failure, the wrapper runs real FFmpeg once using its explicit real-binary path, inheriting stdout/stderr and the
real process exit status. It does not call itself through `PATH`. Success reports the `inkvideo` decode summary on stderr only
when the selected log level or `-stats` allows it.

No Y4M output, transcode, audio processing, or additional FFmpeg options are part of this stage.

## Hardware claims and measurements

WebCodecs identifies a browser API, not the physical decoder used. CI Chromium and WebKit timings are software/browser results;
they are not evidence of hardware acceleration. This route does not label successful decode as hardware accelerated.

The targeted `video-decode` workflow runs each browser separately. Record the route and real-FFmpeg fps from its own run below;
higher fps is better. A route that falls back is reported as such, not counted as a WebCodecs speedup.

Run 52226252050 on `e545266` (one warm-up per mode, then five alternating A/B runs; fps is higher-is-better):

| Browser | Clip | Opt-in route median (range) | Real FFmpeg median (range) | Route / real |
|---|---|---:|---:|---:|
| CI-Chromium | H.264 | WebCodecs 92.1 (88.2-92.5) | 300.0 (300.0-300.0) | 0.31x |
| CI-Chromium | HEVC | real FFmpeg fallback 300.0 (300.0-300.0) | 300.0 (300.0-300.0) | n/a |
| CI-WebKit | H.264 | WebCodecs 63.3 (63.3-65.1) | 300.0 (300.0-300.0) | 0.21x |
| CI-WebKit | HEVC | WebCodecs 45.1 (44.9-45.8) | 300.0 (300.0-300.0) | 0.15x |

These runner results show no speedup for the opt-in WebCodecs route. Chromium has no HEVC WebCodecs decoder and correctly falls
back to real FFmpeg. This does not establish whether an iPad uses hardware decoding; no iPad run was performed here.
FPS is higher-is-better; a route/real value below 1 means the WebCodecs route was slower in that browser.

## Files and proof

- `overlay/usr/local/sbin/ffmpeg`: opt-in decode-only selector; existing transcode selection remains unchanged.
- `overlay.tar`: rebuilt with the updated wrapper.
- `uk-programs.js`: still needs its `overlay.tar?v=` cache version raised; the required edit was denied by session permissions.
- `SERVED.sha256`: still needs regeneration for the rebuilt archive; the required write was denied by session permissions.
- `ROADMAP.md`: WEBCODECS-VIDEO status and hardware-claim wording updated.
- `tests/ffmpeg-door.mjs`: default selection, accepted route, rejected options/codecs, `INKVIDEO=0`, and one-shot fallback with
  original arguments (including a path with spaces), stdout, stderr, and exit status.
- `tests/video-decode.mjs`: compares standalone `inkvideo decode`, forced real FFmpeg, and the opt-in route. Its CI matrix
  reports Chromium and WebKit separately.

Local result: `tests/ffmpeg-door.mjs` passed 38/38. JavaScript syntax, shell syntax, whitespace, and archive-content checks
passed. The targeted Chromium/WebKit measurement workflow passed on `e545266` (run 52226252050). The Linux test and page
checks passed on `b9222ec` (run 52225547392); its catalog gate failed because the overlay cache version and `SERVED.sha256`
could not be updated.

TIDY is still pending: its PR run is `action_required`, and `tidy.yml` has no manual-dispatch trigger. The local
`node tools/style.mjs check origin/main` could not run because the style tools are absent; dependency setup was not performed.

## Limitations and next steps

- CI runners do not establish device hardware decode or battery impact. Do not claim either based on these measurements.
- The route is video-only and requires `-an`; audio decode remains the real FFmpeg's responsibility.
- The version/cache and served-file-inventory gates must pass before merge; neither is represented as passing. `uk-programs.js`
  still references `overlay.tar?v=216`, and `SERVED.sha256` still has the old archive hash.
- Complete those two blocked updates only with explicit authorization, then rerun the Linux/catalog gate at the new head.
- Get the TIDY workflow approval or run its approved equivalent after its style tools are available.
- After the per-browser CI results are recorded, preserve this narrow scope. Any broader FFmpeg option set, Y4M, or audio work
  requires its own approved design and tests.
