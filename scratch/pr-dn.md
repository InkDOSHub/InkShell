**Do not merge without the owner's explicit approval for this PR.**

## What
On the owner's iPhone (27/12) Safari closed a background tab; the new page said running programs stopped "unless the session saved when the page left the screen continues below". Since SESSION-OFF (#972, owner 26/12) no session is saved: Linux always starts fresh. The note now says that, and what is kept (files in ~ and /data, history, folder). Text only (`app/start-safety.js`), `app.js?v=` raised.

## Tests
JITTAIL-IOS checks this note appears (`/The browser closed this tab last time/`, unchanged prefix). TIDY. Other workflows started by the `?v=` raise are cancelled (only the item's).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
