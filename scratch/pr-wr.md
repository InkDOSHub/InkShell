**Do not merge without the owner's explicit approval for this PR.** Design only (docs); no code, no behaviour change.

## Goal
WEBCODECS-ROUTE design asked by the owner on 27/12: routing, hardware-or-ffmpeg criteria, H.264/HEVC support, fallback,
memory/battery/speed, quality and stability tests, numbers and success criteria.

## Found first
Routing already exists on main: #980 (26/12) sends simple H.264/HEVC ffmpeg jobs to `inkvideo`. The ROADMAP row still said
"design first"; corrected. The design is therefore for step 3.

## Evidence reused (no new CI run)
#978 iPad decode 12x/28x; term-video run 51973150207 transcode 1.6x [CI-Chromium], 1.9x [CI-WebKit]; ffmpeg-door 29 checks;
video-files 86 checks.

## Not measured (stated in the doc)
iPad transcode (iPad out of reach, 27/12), peak memory during a transcode, battery, output quality (PSNR).

## Owner decisions asked
3b (CI quality test) now; 3a when the iPad is back; 3c (trims go to hardware) after 3a/3b; 3d (clearer error).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
