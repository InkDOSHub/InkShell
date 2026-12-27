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
Order without the device (iPad out of reach, 27/12): 3b can run now in CI; 3a waits for the iPad.
1. Approve 3b (CI quality test, no product change) now, and 3a when the iPad is back?
2. Approve 3c (behaviour: more jobs go to hardware) after 3a/3b numbers?
3. Failure message for H.264 encodes without WebCodecs (3d): yes/no.
