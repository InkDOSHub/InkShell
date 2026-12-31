**Do not merge without the owner's explicit approval for this PR.**

## What
`docs/LIMITS.md` "Known issues" listed: a game's menu cannot be steered with the on-screen controls (W/A/S/D, fire, use, jump, Enter, Esc, but no arrow keys). This adds ▲ and ▼ (evdev KEY_UP 103 / KEY_DOWN 108) above Enter and Esc in `wl.js`. Small UI addition on the touch pad only; nothing else changes.

## Tests
`tests/touch-pad.mjs` unit part: new `menuKeys` checks (a tap on up, down and Enter gives exactly one press and one release). [container-Chromium] 24/24. CI: the TOUCH-PAD workflow (WebKit) on this PR. Unrelated workflows started by the `?v=` chain are cancelled (only the item's workflow runs).

## Not checked
On a real iPhone/iPad (placement next to the other buttons; geometry: 48 px keys at 244 px from the bottom, above Enter/Esc at 188).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
