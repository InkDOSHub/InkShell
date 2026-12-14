# User feedback

Requests and reports from users (posts, comments, messages), without usernames or links to profiles.
One entry per item: date, where, what was asked, status, next step. Newest first.

| Date | Where | Request / report | Status | Next |
|---|---|---|---|---|
| 2026-12-14 | Reddit post | German keyboard on an iPad Air (M3) with a hardware keyboard: AltGr (Option) characters such as `@` (Option+L), `{` `}` (Option+8/9), `[` `]` (Option+5/6), `\|` (Option+7), `~` (Option+N) and `\` (Option+Shift+7). Works in a-Shell, not in iSH. Asked whether InkShell types them | to test: the page does not set xterm's `macOptionIsMeta`, so Option+key should give the layout's character (untested on a German layout) | owner types each character on an iPad with the German layout; if one fails, fix the key handling in `app.js` |
