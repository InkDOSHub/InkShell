#!/bin/bash
SP=/tmp/claude-0/s/811604267302/scratchpad
export PW=/opt/node-tools/node_modules/playwright
S=socketpair_stream,socketpair_dgram,socketpair_seqpacket,unix_bind_connect,unix_abstract,scm_rights,unix_thread_wait,unix_names_opts
run() { # dir browser out
  cd $1
  if [ $2 = webkit ]; then export PLAYWRIGHT_BROWSERS_PATH=$SP/pwwk/b; else export PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers; fi
  BROWSER=$2 ONLY=x86run MEM4G=0 GATE=$S X86_BB=$SP/dl/busybox timeout 1500 node x86jit/tests/procipc-page.mjs > $SP/$3 2>&1
  echo "$3 exit $?"
}
run $SP/base webkit bu-before-webkit.log
run /home/user/InkShell-bu chromium bu-after-chromium.log
run /home/user/InkShell-bu webkit bu-after-webkit.log
