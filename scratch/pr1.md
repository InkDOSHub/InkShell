Docs only: records the owner-approved production deploy of the #1016 relay code.

- Production `wisp` now serves the code whose sha256 starts `7deaaaec`: the same bytes as `relay/worker.js` on main and as the `wisp-ci` code tested live. Checked by downloading it after the deploy.
- Bindings unchanged: `RELAY_HMAC` and `TURNSTILE_SECRET` (secret_text), compatibility date 2026-10-01.
- r1-relay after the deploy: run 52071211967, 54/54 OK, production refusal rows included.
- Rollback: Cloudflare version `1b2f2955` (#1011).
- States what the tests show and what they don't. Local tests prove the lock; live tests prove the code runs on Cloudflare. No attempt to reach an internal service through Cloudflare's edge or anura was made.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
