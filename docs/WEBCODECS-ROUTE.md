# WEBCODECS-ROUTE: which video jobs go to the device's hardware (design, 27/12)

Owner 27/12: design first, no implementation until the owner approves the change of behaviour. This document starts from
what is already on main, so the decision is about the next step, not about redoing the first two.

## What is already on main
| Step | PR | What it did | Evidence |
|---|---|---|---|
| 1 measure | #978 | decode speed, `inkvideo decode` (WebCodecs) vs catalog `ffmpeg` (software) | owner's iPad (D, 26/12), 1080p 10 s: H.264 429.5 vs 35 fps (12x), HEVC 655.9 vs 23 fps (28x); [CI-WebKit] 2.1x / 2.3x; [CI-Chromium] 3.3x, HEVC no decoder (run 51948939627) |
| 2 route | #980 | `overlay/usr/local/sbin/ffmpeg` (before `/usr/local/bin` on PATH) sends simple H.264/HEVC jobs to `inkvideo` | `tests/ffmpeg-door.mjs` 29 checks (test.yml); `tests/term-video.mjs` run 51973150207: the Hub's "Make smaller" line works, 30 s clip |

The ROADMAP row WEBCODECS-VIDEO still says "next = route ... (design first)": step 2 is done; this file is the design of
step 3.

## Architecture (today)
```
shell: ffmpeg ARGS
  -> /usr/local/sbin/ffmpeg (busybox sh, the "front door")
       every option known here and output a regular .mp4/.mov/.m4v?   no -> real ffmpeg, unchanged
       yes -> /usr/local/libexec/inkvideo-webcodecs (a "JS program": stub WebAssembly, runs inkvideo.js in the program's Worker)
                WebCodecs VideoDecoder -> (scale/fit on OffscreenCanvas) -> VideoEncoder -> MP4 muxer (inkvideo-write.js)
                files read and written in pieces through the Linux calls (never a whole file in memory)
              exit 0  -> done (one stderr line says "WebCodecs (hardware) via inkvideo")
              exit 69 -> no WebCodecs here -> real ffmpeg
              other   -> partial output removed -> real ffmpeg
```
`INKVIDEO=0` always takes the real ffmpeg. Nothing changes for lines the door does not know.

## Choosing hardware or ffmpeg (today's rules)
Taken by inkvideo only when all hold: one `-i`; video codec `libx264`/`h264`/`h264_videotoolbox` -> H.264,
`libx265`/`hevc`/`hevc_videotoolbox` -> HEVC, or none; `-b:v`; at most a plain `scale` or the fit-in-box scale; audio
`-c:a aac` (input audio already AAC) or `copy`, or `-an`; output a regular `.mp4/.mov/.m4v`, not a pipe, not existing
without `-y`. Everything else goes to ffmpeg: pipes, `-f null -`, `-ss/-t/-to`, other filters, several inputs, VP9/AV1
output, other audio.

Inside inkvideo the codec path is chosen per device: `isConfigSupported` with `prefer-hardware`, then `no-preference`
(software inside the browser) for both decoder and encoder (`inkvideo.js` lines 122-125, 353-363, 383-392).

## H.264 and HEVC
| | decode | encode | notes |
|---|---|---|---|
| iPad / iPhone Safari | H.264 and HEVC in hardware (measured decode, 26/12) | asked as `prefer-hardware` | transcode on the device not measured yet |
| [CI-WebKit] | both | both | 1080p -> 720p 50.6 fps vs ffmpeg 27.2 (1.9x), run 51973150207 |
| [CI-Chromium] | H.264; HEVC has no decoder | H.264 | 52.4 vs 32.0 fps (1.6x), same run |
| catalog ffmpeg | both (software) | no H.264/HEVC encoder (LGPL build, no x264/x265) | so a `libx264` line has no software fallback today |

## Fallback
1. Unknown option or output: real ffmpeg (no change from before #980).
2. No WebCodecs (Node, old browser, the engine's own thread): inkvideo exits 69, real ffmpeg.
3. inkvideo fails mid-way: its partial output is deleted, then real ffmpeg.
Gap: for H.264/HEVC *output*, the real ffmpeg cannot encode, so steps 2-3 end in an ffmpeg error (today: "Unrecognized
option 'preset'" for the Hub line). That is the state before #980, not a regression, but the user sees a failure, not
a slower success. Options: leave it (owner choice), or the error line names `inkvideo` and WebCodecs.

## Memory, battery, speed
- Memory: files stream in pieces; frames live only in the decoder/encoder queues. Peak page memory during a 1080p
  transcode was not recorded (to measure: CI Chromium `performance.memory` before/during/after, as in `tests/uptime-logs.mjs`).
- Battery: a web page cannot read energy use. What can be measured is time on the CPU: hardware decode finishes the same
  job 12-28x sooner on the iPad, which normally means less energy, but this is an inference, not a measurement. A device
  check (owner, optional): a 10-minute transcode loop and the battery percent before/after, once with `INKVIDEO=0`.
- Speed: decode 12x/28x on the iPad; transcode 1.6x/1.9x in CI. The iPad transcode number is missing and is the one that
  matters most for the Hub.

## Step 3 proposal (needs the owner's approval before any code)
In order of value to the Hub and users, each a separate PR:
| # | Change | Why | Risk |
|---|---|---|---|
| 3a | measure only: iPad transcode of the Hub line, `INKVIDEO=1` vs `=0`, one command for the owner | the missing number; decides if 3c is worth it | none (a test). Waits: the owner's iPad is out of reach (27/12) |
| 3b | quality check in CI: PSNR of inkvideo's output vs the source, with the catalog ffmpeg (`-lavfi psnr`, if its build has the filter; to check first) | today no test says the hardware output looks right, only that it decodes whole | none (a test) |
| 3c | door takes `-ss`/`-t`/`-to` on the input (trim), the most common option it refuses | trims are frequent in "make a clip" jobs | medium: seek to key frames, audio cut must match |
| 3d | clearer error when an H.264/HEVC encode falls back to an ffmpeg that cannot encode | the user sees why | low |
Not proposed: `-f null -` (benchmark only), frame extraction to images, VP9/AV1 output (no user ask, Safari support uneven).

## Tests that cover this
Existing: `tests/video-files.mjs` (86 checks, readers and muxer, test.yml), `tests/ffmpeg-door.mjs` (29, the door's choices),
`tests/term-video.mjs` (Hub line end to end, speed vs ffmpeg, both browsers), `tests/video-decode.mjs` (decode speed).
Added by 3b: PSNR >= 35 dB at the Hub's 2 Mbit/s 720p (a usual "good" level; to confirm on the first run before it becomes
a threshold). Stability: term-video's 30 s clip both browsers; a 10-minute clip once before 3c.

## Success criteria
| Measure | Target (bigger is better unless said) |
|---|---|
| iPad transcode, Hub line, vs `INKVIDEO=0` | inkvideo finishes; ffmpeg cannot encode H.264 at all today, so success = works, plus fps recorded |
| CI transcode speed vs ffmpeg | stays >= 1.5x (today 1.6x / 1.9x) |
| quality (3b) | PSNR >= 35 dB, both browsers |
| fallback | every refused or failed job ends in ffmpeg with no half file (ffmpeg-door 29/29) |

## Decisions for the owner
3b done 27/12 (results at the end). New option from it: 3e, keep the source's colour in the scale path (product change).
Order without the device (iPad out of reach, 27/12): 3b can run now in CI; 3a waits for the iPad.
1. Approve 3b (CI quality test, no product change) now, and 3a when the iPad is back?
2. Approve 3c (behaviour: more jobs go to hardware) after 3a/3b numbers?
3. Failure message for H.264 encodes without WebCodecs (3d): yes/no.

## 3b result (27/12): quality of the outputs
Test: `tests/term-video.mjs` step 4 with `tests/video-quality.mjs` (host ffmpeg). Source: 1080p30 H.264 `testsrc2` clip
(synthetic, fine moving text: harder than most real video). Reference = source scaled to 1280x720 (bicubic). Bar (bigger is
better unless said): PSNR Y >= 35 dB, worst frame Y >= 30 dB, SSIM >= 0.95, mean colour shift Y <= 2, U/V <= 1 level
(smaller is better), frame count within 2, no decoder error. "As shown" = PSNR after ffmpeg turns each file to RGB by its
own colour tags. Colour tags different from the source = WARN.

[container-Chromium] 10 s clip (CI 30 s runs below):
| Output | kbit/s | PSNR Y/U/V dB | worst Y | SSIM | shift Y/U/V | as shown R/G/B dB | tags | result |
|---|---|---|---|---|---|---|---|---|
| chip `-s 1280x720` | 3304 | 37.8 / 34.6 / 30.3 | 37.0 | 0.989 | -0.07 / -0.40 / -0.22 | not taken | pc, bt709 | OK, WARN tags |
| chip, Hub "Make smaller" 2M | 1994 | 37.4 / 34.1 / 30.0 | 36.0 | 0.986 | -0.06 / -0.19 / -0.13 | 29.8 / 19.3 / 30.6 | pc, bt709, sRGB transfer | OK, WARN tags |
| ffmpeg mpeg4 `-q:v 4` (software) | 5392 | 47.0 / 44.9 / 45.2 | 46.4 | 0.995 | 0 / 0.01 / 0.01 | 31.5 / 35.1 / 32.3 | none (as the source) | OK |
| (for scale) native x264 at 2M, container | 1987 | 45.4 / 45.0 / 45.1 | 42.0 | 0.996 | ~0 | - | none | OK |

Findings:
1. Brightness and structure pass the bar (Y 37-38 dB, SSIM 0.99, every frame, decodes clean in ffmpeg).
2. Colour detail is lower: U/V 34/30 dB vs 45 for x264 at the same bitrate. The pixel values keep the source's mean colour
   (shift < 0.5 level), so this is lost colour detail, not a tint. Likely cause, not proven: the `--scale`/`--fit` path draws
   each frame on a canvas (YUV -> RGB -> YUV).
3. Colour tags: the chip's file declares full range ("pc"), BT.709 and the sRGB transfer, the source declares none. A player
   that follows the tags converts it differently: green "as shown" 19 dB vs 35 for the software file. Whether Safari shows
   a visible change was not checked. Candidate fix (product change, owner's approval): say the colour space when the canvas
   frame is made, or write the source's tags; then re-run this test.
4. In [container-Chromium] and [CI-Chromium] the "chip" is the browser's software H.264 encoder (no GPU); only the iPad
   (3a) says what Apple's hardware encoder gives.

CI run 52155751014 at 87dd3e57, 30 s clip, 900 frames each (software ffmpeg row identical in both: PSNR Y 47.0, SSIM 0.995):
| Output | place | kbit/s (asked) | PSNR Y/U/V dB | worst Y | SSIM | shift Y/U/V | as shown R/G/B dB | tags | result |
|---|---|---|---|---|---|---|---|---|---|
| chip `-s 1280x720` | [CI-Chromium] | 3304 (3318) | 37.8 / 34.6 / 30.3 | 37.0 | 0.989 | -0.08 / -0.42 / -0.23 | 30.0 / 19.4 / 31.2 | pc, bt709 | OK, WARN tags |
| chip, Hub 2M | [CI-Chromium] | 1992 (2000) | 37.4 / 34.2 / 30.0 | 35.8 | 0.986 | -0.06 / -0.27 / -0.16 | 29.7 / 19.4 / 30.7 | pc, bt709 | OK, WARN tags |
| chip `-s 1280x720` | [CI-WebKit] | 1660 (3318) | 35.8 / 33.7 / 29.0 | 34.8 | 0.982 | **-2.69** / 0.31 / **1.34** | 23.1 / 30.1 / 26.6 | none | **FAIL** (shift) |
| chip, Hub 2M | [CI-WebKit] | 1004 (2000) | 35.4 / 33.3 / 28.8 | 33.8 | 0.979 | **-2.68** / 0.44 / **1.52** | 23.0 / 29.4 / 26.5 | none | **FAIL** (shift) |

What CI adds to the findings above:
5. WebKit (the engine of Safari): the chip's output is darker (Y -2.7 levels, bar 2) and shifted towards red (V +1.3 to +1.5,
   bar 1); structure and brightness detail still pass (Y >= 35.4 dB, SSIM >= 0.979, no frame under 30 dB). The software ffmpeg
   file in the same run has no shift, so the shift is in the chip path. Cause not traced (candidate: the canvas colour
   conversion of `--scale`/`--fit`, as in finding 2).
6. WebKit's encoder makes about half the asked bitrate (1004 of 2000 kbit/s for the Hub line): smaller files, a little lower
   quality than asked. Chromium hits the target.
7. Speed in this run, 1080p -> 720p (bigger is better): chip 47.0 vs ffmpeg 25.6 fps [CI-Chromium] (1.8x), 52.2 vs 33.2
   [CI-WebKit] (1.6x).

Result of 3b: the bar is met in Chromium and not in WebKit (colour shift). term-video now fails on WebKit until the colour
path is fixed: that is the test doing its job, not a flaky step. Next (owner's approval, product change): 3e = keep the
source's colour through the scale path (and its tags), then the same test; 3a (iPad) stays the device check.

### Where the colour changes (code read, 27/12; no run)
`inkvideo.js` `scaled()` (lines ~496-506): every `--scale`/`--fit` frame is drawn on an `OffscreenCanvas` 2D context and a
new `VideoFrame` is made from the canvas. That frame is RGB(A) in the canvas colour space (sRGB), so the encoder converts
RGB back to YUV with its own choice of matrix and range: Chromium tags the result sRGB / full range / BT.709 (finding 3),
WebKit's conversion pair does not round-trip (finding 5). The decoder's YUV -> RGB also has to guess the matrix of an
untagged source. This matches all three colour findings; it is still a reading, the 3e PR must show it with the test.
Candidate 3e designs, to compare with the same term-video run:
- a) scale in YUV, without RGB: `VideoFrame.copyTo` the I420 planes, scale them (bilinear, in the Worker), a new I420
  `VideoFrame` with the source's `colorSpace`. Keeps colour exactly; costs CPU (to measure against today's fps).
- b) keep the canvas, give the encoder an explicit `colorSpace` matching the source (or BT.709 limited range for HD),
  and write the tags. Cheaper; may not fix WebKit's shift.
Pass = the 3b bar on both browsers, and speed still >= 1.5x ffmpeg.

## 3a result (owner's iPhone, 27/12, published build: without 3e)
BBB 1080p H.264 10 s (30.7 MB, the #978 clip), the Hub's "Make smaller" line through the ffmpeg door, then the catalog
ffmpeg (software, mpeg4 `-q:v 4`) on the same file. Smaller time is better.
| path | [iPhone] | [container-Chromium] same paste |
|---|---|---|
| Hub line, hardware (`(hw)` in inkvideo's line) | 3230 ms total; encode 2.19 s = 137.0 fps; 1413450 bytes | 5190 ms; 58.3 fps `(any)` |
| catalog ffmpeg, software | 13660 ms; 15467803 bytes | 18260 ms |
| time ratio, software / hardware | 4.2 (whole line), 6.2 (encode step) | 3.5 |
Output: 1280x720, 300/300 frames, 30 fps.
Not a like-for-like benchmark (owner 27/12): the two paths use different codecs and settings (H.264 at 2 Mbit/s in the
device encoder vs MPEG-4 part 2 `-q:v 4` in WebAssembly, 15.5 MB). It is real evidence that the hardware path works on
the iPhone and how long the Hub's line takes there, not a measured acceleration factor.
Bitrate: 1413450 bytes in 10 s = 1.13 Mbit/s for 2 Mbit/s asked (56%): the same undershoot as [CI-WebKit] (1004 of 2000
kbit/s), now seen on a real device. 3e's constant mode request did not change it in CI. Next small step (internal fix,
same test): after the first seconds, compare the bytes made with the asked rate and raise the encoder's target to
compensate (`encoder.configure` again at a key frame), bounded at 2x; pass = within 15% of the asked rate in
[CI-WebKit], colour bar still met.
Not measured on the device: quality (needs the host ffmpeg), the 3e build (not published until merged).

## Bitrate (27/12, PR #1043, stacked on #1039)
Problem: WebKit's encoder makes about half the asked bitrate, also with `bitrateMode: 'constant'` ([CI-WebKit] 1004 of
2000 kbit/s for the Hub line, 1662 of 3318 for the default rate; iPhone 1.13 of 2 Mbit/s). Chromium is on target.
Fix (`inkvideo.js` `decideRate`): the first two key-frame intervals (4 s) of a transcode are held in memory, not written;
the bytes of the second interval give the rate this browser makes. Under 85% of the asked rate the run stops and the
conversion starts again from the start (output created again, input read again) with the rate raised by asked / made,
at most 2x. One encoder setup ends in the file (one avcC/hvcC sample entry, no reconfigure mid-stream). On target, the
held pieces are written and the same run goes on (no extra time). A 2-4 s clip is judged by its first interval; a
shorter one is kept as made; a raised rate the browser refuses falls back to the asked one.
Why the second interval: the first design measured 0-2 s; there WebKit made 57% of the asked rate but 50% over the whole
file, so the raise reached only 1752 of 2000 (run 52181666318). Measuring 2-4 s (49.5%) hit the target.

Made vs asked bitrate, 30 s 1080p clip to 720p (kbit/s; closer to asked is better):
| line | asked | [CI-WebKit] before | [CI-WebKit] first design | [CI-WebKit] now | [CI-Chromium] now |
|---|---|---|---|---|---|
| Hub "Make smaller" `-b:v 2M` | 2000 | 1004 | 1752 (88%) | 2002 (100%) | 1994 (100%) |
| inkvideo `-s 1280x720`, default rate | 3318 | 1662 | 2909 (88%) | 3320 (100%) | 3303 (100%) |
Runs: before = #1039's CI; first design 52181666318; now 52182769862 (both browsers OK).

Quality now (bar: PSNR Y >= 35, worst >= 30, SSIM >= 0.95, shift Y <= 2, U/V <= 1; bigger PSNR/SSIM is better):
| line | browser | PSNR Y/U/V | worst Y | SSIM | shift Y/U/V | frames | decode errors |
|---|---|---|---|---|---|---|---|
| Hub 2M | [CI-WebKit] | 42.25/39.75/36.05 | 39.47 | 0.9894 | 0.04/0.17/0.08 | 900/900 | 0 |
| Hub 2M | [CI-Chromium] | 39.95/37.46/33.67 | 37.22 | 0.9861 | 0.11/0.13/0.12 | 900/900 | 0 |
| default rate | [CI-WebKit] | 43.83/41.22/36.65 | 41.19 | 0.9925 | 0.02/0.04/0.04 | 900/900 | 0 |
| default rate | [CI-Chromium] | 40.79/38.15/33.93 | 39.09 | 0.9893 | 0.08/0.03/0.01 | 900/900 | 0 |

Cost of the check: in Chromium none (no second run). In WebKit the first run is thrown away when it stops: 0.59 s (Hub
line) and 0.74 s (default rate) in [CI-WebKit], against a whole conversion of 6.6 s and 7.9 s (about 9%). The held 4 s
cost memory: about 1 MB at 2 Mbit/s.
Open: WebKit made 49.5% in this run, so the raise is at its 2x cap; a device that makes less than half would still be
under the asked rate (iPhone made 56%: raise 1.77x). Not yet measured on the iPhone (needs the build published).
